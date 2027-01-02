// Requires features: attendance
import { describe, expect, it, vi } from "vitest";
import type { Db } from "@niho-finance/db";
import { employeeOperations } from "../src/operations/employees";
import { runOperation } from "../src/run";

const operation = (name: string) => employeeOperations.operations.find((op) => op.name === name)!;
const now = new Date("2027-01-01T00:00:00Z");
const db = {
  company: {
    findFirst: vi.fn().mockResolvedValue({ externalApiEnabled: true, attendanceEnabled: true }),
  },
  employee: {
    findFirst: vi.fn().mockResolvedValue(null),
    findMany: vi.fn().mockResolvedValue([
      {
        id: "one",
        name: "架空の社員",
        kind: "employee",
        isActive: true,
        payrollReady: false,
        hiredOn: null,
        leftOn: null,
        updatedAt: now,
        user: { email: "staff@example.test", updatedAt: now },
      },
    ]),
  },
  user: { findFirst: vi.fn().mockResolvedValue(null) },
  segment: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
  externalReference: { findMany: vi.fn().mockResolvedValue([]) },
} as unknown as Db;
function call(name: string, scopes: string[]) {
  return runOperation(db, operation(name), {
    caller: { keyId: "key", integrationId: "test", keyLastUsedAt: now, scopes },
    now,
    idempotencyKey: null,
    readInput: () => ({}),
  });
}
describe("従業員名簿", () => {
  it.each(["attendance:read", "employees:read"])(
    "%s で一覧だけを読み、書き込みは拒む",
    async (scope) => {
      const result = await call("attendance.employees", [scope]);
      expect(result.body).toMatchObject({ items: [{ id: "one", externalId: null }] });
      expect(JSON.stringify(result.body).includes("staff@example.test")).toBe(
        scope === "employees:read",
      );
      for (const op of employeeOperations.operations.filter((op) => op.method !== "GET"))
        await expect(call(op.name, [scope])).rejects.toMatchObject({ code: "insufficient_scope" });
    },
  );
  it("勤怠の権限で個別の名簿を読めない", async () => {
    await expect(call("employees.get", ["attendance:read"])).rejects.toMatchObject({
      code: "insufficient_scope",
    });
    await expect(call("attendance.employees", ["employees:write"])).rejects.toMatchObject({
      code: "insufficient_scope",
    });
  });
  it("再送で読み取り権限を失った場合もメールを隠す", () => {
    const op = operation("employees.create");
    expect(
      op.visibleOutput?.({ id: "one", email: "staff@example.test" }, ["employees:write"]),
    ).toEqual({ id: "one" });
  });
  it("名簿以外の項目と不正な値を拒む", () => {
    const input = operation("employees.create").input;
    const person = { name: "架空の社員", kind: "employee", hiredOn: "2026-04-01" };
    expect(input.safeParse(person).success).toBe(true);
    for (const key of ["role", "birthDate", "address", "phone", "account", "myNumber", "basePay"])
      expect(input.safeParse({ ...person, [key]: "test" }).success).toBe(false);
    for (const value of [
      { name: " " },
      { kind: "owner" },
      { hiredOn: "2026-02-29" },
      { externalId: "../x" },
      { email: null },
      { email: "bad" },
    ])
      expect(input.safeParse({ ...person, ...value }).success).toBe(false);
    expect(operation("employees.update").input.safeParse({ id: "one", leftOn: null }).success).toBe(
      true,
    );
  });
});
