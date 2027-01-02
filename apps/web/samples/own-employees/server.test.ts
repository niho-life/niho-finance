import { type ChangeFinance, type Finance } from "#finance/server";
import { expect, test } from "vitest";
import own from "./server";

test("従業員を確認して研修を登録し、一覧に出す", async () => {
  const calls: string[] = [];
  const sql = (parts: TemplateStringsArray, ...values: unknown[]) => {
    if (parts[0]!.trim().startsWith("INSERT")) {
      expect(parts.join("?")).toMatch(
        /ON CONFLICT \(request_key\) DO UPDATE SET request_key=excluded.request_key\s+RETURNING id/,
      );
      expect(values.at(-1)).toBe("retry");
    }
    calls.push(parts.join("?").trim().split(" ")[0]!);
    if (values[0] !== "employee-1") throw new Error("Wrong employee");
    return Promise.resolve([{ id: "training-1" }]);
  };
  const finance = {
    call: (name: string, input: { id: string }) => {
      calls.push(name);
      if (input.id !== "employee-1") throw new Error("Wrong employee");
      return Promise.resolve();
    },
    sql,
  } as unknown as Finance;
  const [register, list] = own.api;
  const input = {
    employeeId: "employee-1",
    on: "2027-01-01",
    name: "安全研修",
    expiresOn: "2028-01-01",
  };
  expect(register!.input.safeParse({ ...input, on: "2027-02-30" }).success).toBe(false);
  if (register?.method !== "POST" || list?.method !== "GET") throw new Error();
  const result = await register.run(finance, register.input.parse(input), "retry");
  const trainings = await list.run(finance, list.input.parse({ employeeId: input.employeeId }));
  expect(result).toEqual({ id: "training-1" });
  expect(trainings).toEqual({ items: [{ id: "training-1" }] });
  expect(calls).toEqual(["employees.get", "INSERT", "SELECT"]);
});

test("締めの再配信は変化 ID で重複を防ぐ", async () => {
  const sql = (parts: TemplateStringsArray, ...values: unknown[]) => {
    expect(parts.join("?")).toMatch(/ON CONFLICT \(change_id\) DO NOTHING/);
    expect(values).toEqual(["event-1", "2027-01"]);
    return Promise.resolve([]);
  };
  const finance = { user: null, sql } as unknown as ChangeFinance<"own:write">;
  await own.changes["attendance.closed"]!.run(finance, {
    id: "event-1",
    name: "attendance.closed",
    entity: "attendance_closing",
    entityId: "2027-01",
    relatedId: null,
    occurredAt: "2027-02-01T00:00:00Z",
  });
});
