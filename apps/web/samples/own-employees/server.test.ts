import { type Finance } from "#finance/server";
import { expect, test } from "vitest";
import own from "./server";

test("従業員を確認して研修を登録し、一覧に出す", async () => {
  const calls: string[] = [];
  const sql = (parts: TemplateStringsArray, ...values: unknown[]) => {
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
  const result = await register!.run(finance, register!.input.parse(input));
  const trainings = await list!.run(finance, list!.input.parse({ employeeId: input.employeeId }));
  expect(result).toEqual({ id: "training-1" });
  expect(trainings).toEqual({ items: [{ id: "training-1" }] });
  expect(calls).toEqual(["employees.get", "INSERT", "SELECT"]);
});
