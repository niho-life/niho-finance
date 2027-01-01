import { defineOwn, type Finance } from "#finance/server";
import { expect, test } from "vitest";
import own from "./server";

test("取引先を確認して訪問を登録し、一覧に出す", async () => {
  const calls: string[] = [];
  const sql = (parts: TemplateStringsArray, ...values: unknown[]) => {
    calls.push(parts.join("?").trim().split(" ")[0]!);
    if (values[0] !== "partner-1") throw new Error("Wrong partner");
    return Promise.resolve([{ id: "visit-1" }]);
  };
  const finance = {
    call: (name: string, input: { id: string }) => {
      calls.push(name);
      if (input.id !== "partner-1") throw new Error("Wrong partner");
      return Promise.resolve();
    },
    sql,
  } as unknown as Finance;
  const [register, list] = own.api;
  const input = { partnerId: "partner-1", on: "2027-01-01", memo: "初回訪問" };
  expect(register!.input.safeParse({ ...input, on: "2027-02-30" }).success).toBe(false);
  const result = await register!.run(finance, register!.input.parse(input));
  const visits = await list!.run(finance, list!.input.parse({ partnerId: input.partnerId }));
  expect(result).toEqual({ id: "visit-1" });
  expect(visits).toEqual({ items: [{ id: "visit-1" }] });
  expect(calls).toEqual(["partners.get", "INSERT", "SELECT"]);
});

test("処理に許可した操作と項目の型", () => {
  const declaration = defineOwn({
    changes: {
      "invoice.paid": {
        allow: ["invoices.get"],
        run: async (finance) => {
          await finance.call("invoices.get", { id: "i" });
          // @ts-expect-error Outside allow.
          await finance.call("partners.get", { id: "p" });
        },
      },
    },
  });
  expect(declaration.changes["invoice.paid"]?.allow).toEqual(["invoices.get"]);
});
