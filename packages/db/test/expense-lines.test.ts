import type { Prisma } from "../src/prisma";
import { expect, it } from "vitest";
import { expenseReportLines } from "../src/expense-reports";
import { backupTableSpecs } from "../src/backup";
import { expenseSettlementCsv } from "../src/expense-settlement";

const legacy = {
  itemId: "example",
  spentOn: "2026-12-01" as const,
  description: "架空の利用料",
  amount: "100",
};
it("reads legacy lines and preserves explicit values across JSON", () => {
  expect(expenseReportLines([legacy])).toEqual([legacy]);
  const line = {
    ...legacy,
    taxRate: "8",
    registration: "registered",
    distance: {
      departure: "架空駅",
      arrival: "架空港",
      direction: "round_trip",
      distanceTenths: "15",
      unitPriceTenths: 105,
    },
  };
  const restored: Prisma.JsonValue = JSON.parse(JSON.stringify([line])) as Prisma.JsonValue;
  expect(expenseReportLines(restored)).toEqual([line]);
  expect(() => expenseReportLines([{ ...line, registrationNumber: "T123" }])).toThrow();
  expect(() =>
    expenseReportLines([{ ...line, registration: "none", registrationNumber: "T123" }]),
  ).toThrow();
  const detail = expenseReportLines([line])[0]!;
  const csv = expenseSettlementCsv({
    name: "架空",
    paidOn: legacy.spentOn,
    total: 100n,
    lines: [
      {
        detail,
        spentOn: legacy.spentOn,
        amount: 100n,
        description: "=架空",
        document: null,
        transport: null,
      },
    ],
  });
  expect(new TextDecoder().decode(csv.content)).toContain(
    "'=架空,100,8,あり,,架空駅,架空港,往復,1.5,10.5",
  );
});
it("includes settings and report lines in backup metadata", () => {
  const specs = backupTableSpecs();
  expect(
    specs.find((row) => row.table === "expense_item")?.columns.map((row) => row.column),
  ).toEqual(expect.arrayContaining(["unit_price_tenths", "book_only_reason"]));
  expect(specs.find((row) => row.table === "expense_report")?.byColumn.has("lines")).toBe(true);
});
