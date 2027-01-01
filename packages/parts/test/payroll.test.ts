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
