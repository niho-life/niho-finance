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

it("adds up to the net pay and names the tables it used", () => {
  const output = runOperation(payrollPart, "monthly", monthly);
  expect(output).toMatchObject({ result: { grossPay: 300_000, residentTax: 0 } });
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
  checkRows(
    "bonus",
    {
      insurance: monthly.insurance,
      paymentDate: monthly.paymentDate,
      worker: monthly.worker,
      coverage: monthly.coverage,
      taxColumn: monthly.taxColumn,
      bonus: 300000,
      previousMonth: null,
      priorHealthStandardBonus: 0,
    },
    [],
  );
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
