import { describe, expect, it } from "vitest";
import { runOperation } from "../src/operation";
import { payrollPart } from "../src/payroll/part";

const monthly = {
  insurance: { kenpoPrefecture: "14" },
  paymentDate: "2026-07-25",
  premiumMonth: "2026-06",
  worker: "employee",
  taxablePay: 300_000,
  standardRemuneration: { health: 320_000, pension: 320_000 },
  coverage: { health: true, care: false, pension: true, employment: true },
  taxColumn: { column: "kou", dependents: 1 },
};

const bonus = {
  insurance: monthly.insurance,
  paymentDate: monthly.paymentDate,
  worker: monthly.worker,
  coverage: monthly.coverage,
  taxColumn: monthly.taxColumn,
  bonus: 450_000,
  previousMonth: null,
  priorHealthStandardBonus: 0,
};

it("adds up to the net pay and names the tables it used", () => {
  const output = runOperation(payrollPart, "monthly", monthly);
  expect(output).toMatchObject({
    result: {
      grossPay: 300_000,
      residentTax: 0,
      coverage: monthly.coverage,
      socialInsurance: { health: 16240, pension: 29280 },
    },
  });
  const { result, basis } = output as unknown as {
    result: { grossPay: number; totalDeductions: number; netPay: number };
    basis: { from: string }[];
  };
  expect(result.netPay).toBe(result.grossPay - result.totalDeductions);
  expect(basis).toHaveLength(4);
});

function checkRows(
  operation: string,
  input: unknown,
  extra: { key: string; name: string; amount: number }[],
) {
  const output = runOperation(payrollPart, operation, input);
  if ("error" in output) throw new Error(output.error.message);
  const result = output.result as {
    socialInsurance: { health: number; pension: number };
    employmentInsurance: number;
    incomeTax: number;
    totalDeductions: number;
    deductionLines: { amount: number }[];
  };
  expect(result.deductionLines).toEqual([
    {
      key: "health",
      name: "健康保険（介護・支援金を含む）",
      amount: result.socialInsurance.health,
    },
    { key: "pension", name: "厚生年金", amount: result.socialInsurance.pension },
    { key: "employmentInsurance", name: "雇用保険", amount: result.employmentInsurance },
    { key: "incomeTax", name: "所得税", amount: result.incomeTax },
    ...extra,
  ]);
  expect(result.deductionLines.reduce((sum, row) => sum + row.amount, 0)).toBe(
    result.totalDeductions,
  );
  return result;
}

it("keeps zero rows and omits zero extras", () => {
  const resident = { key: "residentTax", name: "住民税", amount: 0 };
  checkRows("monthly", monthly, [resident]);
  const officer = checkRows(
    "monthly",
    {
      ...monthly,
      worker: "officer",
      coverage: { ...monthly.coverage, employment: false },
      postTaxDeductions: 0,
      adjustments: { incomeTax: 50, socialInsurance: -50 },
    },
    [resident],
  );
  expect(officer.employmentInsurance).toBe(0);
});

it("lists the tax before adjustments and adds the two adjustments once", () => {
  checkRows(
    "monthly",
    {
      ...monthly,
      residentTax: 12000,
      postTaxDeductions: 3000,
      adjustments: { incomeTax: -500, socialInsurance: 200 },
    },
    [
      { key: "residentTax", name: "住民税", amount: 12000 },
      { key: "postTaxDeductions", name: "その他の控除", amount: 3000 },
      { key: "adjustment", name: "調整", amount: -300 },
    ],
  );
});

it("lists the four bonus deductions", () => {
  checkRows("bonus", bonus, []);
});

describe("年齢による保険の対象", () => {
  const premiumMonth = "2026-12";
  const joined = { health: true, pension: true, employment: true };
  const office = { ...monthly.insurance, premiumMonth };
  const person = {
    standardRemuneration: monthly.standardRemuneration,
    coverage: { health: true, pension: true },
  };

  it.each([
    ["1987-01-01", true, true, true, 18832, 29280, 26482, 41175],
    ["1962-01-01", true, false, true, 16240, 29280, 22837, 41175],
    ["1957-01-01", true, false, false, 16240, 0, 22837, 0],
    ["1951-12-20", false, false, false, 0, 0, 0, 0],
    ["1975-03-12", true, true, true, 18832, 29280, 26482, 41175],
  ] as const)(
    "matches manual coverage for %s",
    (
      birthDate,
      health,
      care,
      pension,
      monthlyHealth,
      monthlyPension,
      bonusHealth,
      bonusPension,
    ) => {
      const coverage = { health, care, pension, employment: true };
      const salary = { ...monthly, premiumMonth, paymentDate: "2027-01-25" };
      const award = { ...bonus, paymentDate: "2026-12-25" };
      const pay = runOperation(payrollPart, "monthly", { ...salary, birthDate, coverage: joined });
      expect(pay).toMatchObject({
        result: { coverage, socialInsurance: { health: monthlyHealth, pension: monthlyPension } },
      });
      expect(pay).toEqual(runOperation(payrollPart, "monthly", { ...salary, coverage }));
      const result = runOperation(payrollPart, "bonus", { ...award, birthDate, coverage: joined });
      expect(result).toMatchObject({
        result: { coverage, socialInsurance: { health: bonusHealth, pension: bonusPension } },
      });
      expect(result).toEqual(runOperation(payrollPart, "bonus", { ...award, coverage }));
    },
  );

  it("respects exclusions and requires health insurance for care", () => {
    const birthDate = "1975-03-12";
    for (const coverage of [
      { ...joined, care: false, pension: false },
      { ...joined, health: false, care: true },
    ]) {
      expect(
        runOperation(payrollPart, "monthly", { ...monthly, birthDate, coverage }),
      ).toMatchObject({
        result: { coverage: { ...coverage, care: false } },
      });
    }
  });

  it("uses the premium month for each person in the office", () => {
    const output = runOperation(payrollPart, "office-insurance", {
      ...office,
      people: [{ ...person, birthDate: "1957-01-01" }],
    });
    expect(output).toMatchObject({ result: { pension: { full: 0 }, health: { employee: 16240 } } });
    expect(output).toEqual(
      runOperation(payrollPart, "office-insurance", {
        ...office,
        people: [{ ...person, coverage: { health: true, care: false, pension: false } }],
      }),
    );
  });

  it("points to missing care when no birth date was given", () => {
    const message = "介護保険の対象かどうかを指定するか、birthDate（生年月日）を渡してください";
    for (const [operation, input] of [
      ["monthly", monthly],
      ["bonus", bonus],
    ] as const) {
      expect(runOperation(payrollPart, operation, { ...input, coverage: joined })).toMatchObject({
        error: { code: "INVALID_INPUT", errors: [{ field: "coverage.care", message }] },
      });
    }
    expect(
      runOperation(payrollPart, "office-insurance", {
        ...office,
        people: [{ ...person, birthDate: "1975-03-12" }, person],
      }),
    ).toMatchObject({ error: { errors: [{ field: "people.1.coverage.care", message }] } });
  });

  it.each(["2026-07-26", "9999-12-31"])("rejects a future birth date %s", (birthDate) => {
    expect(runOperation(payrollPart, "monthly", { ...monthly, birthDate })).toMatchObject({
      error: { code: "INVALID_INPUT", errors: [{ field: "birthDate" }] },
    });
  });
});

describe("通勤手当", () => {
  it.each([
    [{ method: "transit", allowance: 12000, fare: 15000 }, 15000, 12000, 0],
    [{ method: "vehicle", allowance: 12000, km: 10 }, 7300, 7300, 4700],
    [
      { method: "both", allowance: 28000, fare: 10000, km: 15, parking: 6000, toll: 1000 },
      29500,
      28000,
      0,
    ],
  ] as const)("matches a manual split for %j", (commuting, limit, nonTaxable, taxable) => {
    const input = { ...monthly, nonTaxablePay: 1000 };
    const output = runOperation(payrollPart, "monthly", { ...input, commuting });
    const manual = runOperation(payrollPart, "monthly", {
      ...input,
      taxablePay: input.taxablePay + taxable,
      nonTaxablePay: input.nonTaxablePay + nonTaxable,
    });
    if ("error" in manual) throw new Error(manual.error.message);
    expect(manual.result).not.toHaveProperty("commuting");
    expect(output).toMatchObject({
      result: { commuting: { limit, nonTaxable, taxable } },
      basis: [...manual.basis, { id: "commuting-2026" }],
    });
    expect(output).toMatchObject({ result: manual.result });
  });

  it("refuses a payment before the commuting tables", () => {
    expect(
      runOperation(payrollPart, "monthly", {
        ...monthly,
        paymentDate: "2025-03-31",
        commuting: { method: "transit", allowance: 1000, fare: 1000 },
      }),
    ).toMatchObject({ error: { code: "UNSUPPORTED_PERIOD", errors: [] } });
  });

  it.each([
    { method: "transit", allowance: 1000, fare: 1000, km: 2 },
    { method: "both", allowance: 1000, km: 2 },
    { method: "vehicle", allowance: -1, km: 0 },
    { method: "vehicle", allowance: 1000, km: 1.5 },
  ])("rejects invalid commuting terms %j", (commuting) => {
    expect(runOperation(payrollPart, "monthly", { ...monthly, commuting })).toMatchObject({
      error: { code: "INVALID_INPUT" },
    });
  });
});

it("uses Japanese validation messages and preserves the yen message", () => {
  const output = runOperation(payrollPart, "monthly", {
    ...monthly,
    insurance: undefined,
    taxablePay: "0",
  });
  if (!("error" in output)) throw new Error("Expected validation errors");
  const [insurance, taxablePay] = output.error.errors;
  if (!insurance || !taxablePay) throw new Error("Expected both field errors");
  expect(insurance.field).toBe("insurance");
  expect(insurance.message).toContain("無効な入力");
  expect(insurance.message).not.toContain("Invalid input");
  expect(taxablePay.message).toBe("円の整数で指定してください（±9,007,199,254,740,991 まで）");
});

it("refuses a month without a table instead of using another one", () => {
  expect(
    runOperation(payrollPart, "monthly", {
      ...monthly,
      paymentDate: "2019-07-25",
      premiumMonth: "2019-06",
    }),
  ).toMatchObject({ error: { code: "UNSUPPORTED_PERIOD", errors: [] } });
});

it("names the field of a standard remuneration that is not in the table", () => {
  expect(
    runOperation(payrollPart, "monthly", {
      ...monthly,
      standardRemuneration: { health: 321_000, pension: 320_000 },
    }),
  ).toMatchObject({
    error: {
      errors: [{ code: "UNKNOWN_STANDARD_REMUNERATION", field: "standardRemuneration.health" }],
    },
  });
});

describe("賞与・年末調整・社会保険", () => {
  const salary = { pay: 3600000, socialInsurance: 500000, withheld: 80000 };
  it("requires the prior health bonus total", () => {
    expect(
      runOperation(payrollPart, "bonus", {
        insurance: monthly.insurance,
        paymentDate: monthly.paymentDate,
        worker: monthly.worker,
        coverage: monthly.coverage,
        taxColumn: monthly.taxColumn,
        bonus: 300000,
        previousMonth: null,
      }),
    ).toMatchObject({ error: { errors: [{ field: "priorHealthStandardBonus" }] } });
  });
  it("returns no settlement for an ineligible employee", () => {
    expect(
      runOperation(payrollPart, "year-end", { year: 2026, salary, taxColumn: "otsu" }),
    ).toMatchObject({ result: { eligible: false, settlement: null } });
  });
  it("points inside the declaration", () => {
    expect(
      runOperation(payrollPart, "year-end", {
        year: 2026,
        salary,
        taxColumn: "kou",
        declaration: { insurance: { newGeneral: -1 } },
      }),
    ).toMatchObject({ error: { errors: [{ field: "declaration.insurance.newGeneral" }] } });
  });
  it("points to the person with an invalid grade", () => {
    const person = {
      standardRemuneration: monthly.standardRemuneration,
      coverage: { health: true, pension: true, care: false },
    };
    expect(
      runOperation(payrollPart, "office-insurance", {
        ...monthly.insurance,
        premiumMonth: monthly.premiumMonth,
        people: [person, { ...person, standardRemuneration: { health: 321000, pension: 320000 } }],
      }),
    ).toMatchObject({ error: { errors: [{ field: "people.1.standardRemuneration.health" }] } });
  });
});
