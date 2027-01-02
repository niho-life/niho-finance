import { describe, expect, it } from "vitest";
import { employeeCreateSchema, employeeUpdateSchema } from "../src/schemas";

const employee = {
  name: "架空 太郎",
  kind: "officer",
  birthDate: "1990-04-15",
  basePay: "300000",
  commuteAllowance: "",
  socialInsured: false,
  insuredFrom: "",
  healthSmr: "",
  pensionSmr: "",
  employmentInsured: false,
  taxColumn: "kou",
  residentTax: "0",
  leftOn: "",
  hiredOn: "2026-11-02",
};

describe("employee withholding dependents", () => {
  it("requires an explicit count when creating or updating an employee", () => {
    expect(employeeCreateSchema.safeParse(employee).success).toBe(false);
    for (const dependents of ["", "  ", null]) {
      expect(employeeCreateSchema.safeParse({ ...employee, dependents }).success).toBe(false);
      expect(
        employeeUpdateSchema.safeParse({ ...employee, id: "employee-1", dependents }).success,
      ).toBe(false);
    }
    expect(employeeUpdateSchema.safeParse({ ...employee, id: "employee-1" }).success).toBe(false);
  });

  it("accepts an explicit zero", () => {
    expect(employeeCreateSchema.parse({ ...employee, dependents: "0" }).dependents).toBe(0);
  });
});

it("役員と月給の制約、日給・時給の必須項目を検証する", () => {
  const hourly = {
    ...employee,
    dependents: 0,
    payType: "hourly",
    unitPay: 1200n,
    dailyWorkMinutes: 480,
    commuteDaily: true,
  };
  expect(employeeCreateSchema.safeParse(hourly).success).toBe(false);
  const valid = { ...hourly, kind: "employee" };
  expect(employeeCreateSchema.parse(valid)).toMatchObject({
    unitPay: 1200n,
    dailyWorkMinutes: 480,
    commuteDaily: true,
  });
  for (const patch of [
    { unitPay: 0n },
    { dailyWorkMinutes: 0 },
    { dailyWorkMinutes: 1441 },
    { payType: "monthly" },
  ])
    expect(employeeCreateSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  expect(employeeCreateSchema.parse({ ...employee, dependents: 0 })).toMatchObject({
    payType: "monthly",
    unitPay: null,
    dailyWorkMinutes: null,
    commuteDaily: false,
  });
});
