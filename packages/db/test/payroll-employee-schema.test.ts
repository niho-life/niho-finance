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
    expect(employeeUpdateSchema.safeParse({ ...employee, id: "employee-1" }).success).toBe(false);
  });

  it("accepts an explicit zero", () => {
    expect(employeeCreateSchema.parse({ ...employee, dependents: "0" }).dependents).toBe(0);
  });
});
