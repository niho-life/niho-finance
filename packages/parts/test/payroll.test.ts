import { expect, it } from "vitest";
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
