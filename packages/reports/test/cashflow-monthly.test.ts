import { describe, expect, it } from "vitest";
import {
  buildCashflowForecast,
  buildMonthlyCashflow,
  monthlyCashflowCsvRows,
  type CashflowInputs,
} from "../src";
import { CF_BOOK, CF_INPUTS, CF_RECURRING, CF_START, cfEntry } from "./fixtures/cashflow";

describe("monthly cashflow", () => {
  it("reconciles the actual closing balance with the book and every planned month with the line", () => {
    const forecast = buildCashflowForecast(CF_BOOK, CF_INPUTS, { start: CF_START });
    const report = buildMonthlyCashflow(CF_BOOK, forecast);
    for (const month of report.columns) {
      const balance =
        month.kind === "actual"
          ? buildCashflowForecast(CF_BOOK, CF_INPUTS, { start: month.to, days: 0 }).opening.total
          : forecast.balances[forecast.dates.indexOf(month.to)];
      expect(month.closing).toBe(balance);
    }
    const actual = report.columns.filter((column) => column.kind === "actual");
    const planned = report.columns.filter((column) => column.kind === "planned");
    expect(actual.at(-1)?.closing).toBe(planned.at(0)?.opening);
    expect(planned).toHaveLength(3);
    expect(monthlyCashflowCsvRows(report)[1]).toContain("2026/12 予定");
  });

  it("matches a recurring payment to an equal and dated deadline once", () => {
    const recurring = CF_RECURRING.find((item) => item.id === "r:salary")!;
    const taxRecurring = { ...recurring, accountId: "acc:2120", amount: -45_000n };
    const input: CashflowInputs = {
      ...CF_INPUTS,
      recurring: [taxRecurring, { ...taxRecurring, id: "r:another-payment" }],
      deadlines: [
        { date: "2026-12-25", title: "法人税等", amount: 45_000n, accountCodes: ["2120"] },
      ],
    };
    const report = buildCashflowForecast(CF_BOOK, input, { start: CF_START });
    const payments = report.events.filter(
      (event) => event.date === "2026-12-25" && event.amount === -45_000n,
    );
    expect(payments.map((event) => event.kind)).toEqual(["recurring", "deadline"]);
  });

  it("excludes non-cash offsets in compound payroll entries", () => {
    const entry = cfEntry("compound", 99, "2026-12-15", "給与", [
      ["debit", "5200", 300_000n],
      ["credit", "2300", 50_000n],
      ["credit", "1100", 250_000n, "bank"],
    ]);
    const source = { ...CF_BOOK, entries: [...CF_BOOK.entries, entry] };
    const forecast = buildCashflowForecast(
      source,
      { ...CF_INPUTS, recurring: [], deadlines: [], receivables: [], payables: [] },
      { start: CF_START },
    );
    const report = buildMonthlyCashflow(source, forecast);
    const month = report.columns.find((column) => column.kind === "planned")!;
    expect(month.movements.filter((movement) => movement.line === "payroll")).toContainEqual({
      line: "payroll",
      amount: -250_000n,
    });
    expect(month.movements.filter((movement) => movement.line === "tax")).not.toContainEqual({
      line: "tax",
      amount: 50_000n,
    });
  });

  it("uses the account category for deadline payments", () => {
    const source = {
      ...CF_BOOK,
      accounts: CF_BOOK.accounts.map((account) =>
        account.code === "2120" ? { ...account, cashflowCategory: "financing" as const } : account,
      ),
    };
    const forecast = buildCashflowForecast(
      source,
      {
        ...CF_INPUTS,
        recurring: [],
        deadlines: [{ date: "2026-12-25", title: "納付", amount: 45_000n, accountCodes: ["2120"] }],
      },
      { start: CF_START },
    );
    const report = buildMonthlyCashflow(source, forecast);
    expect(report.columns.find((column) => column.kind === "planned")?.movements).toContainEqual({
      line: "financing",
      amount: -45_000n,
    });
  });

  it("uses account overrides while preserving the reconciled monthly balance", () => {
    const forecast = buildCashflowForecast(CF_BOOK, CF_INPUTS, { start: CF_START });
    const source = {
      ...CF_BOOK,
      accounts: CF_BOOK.accounts.map((account) =>
        account.code === "5300" ? { ...account, cashflowCategory: "investing" as const } : account,
      ),
    };
    const changed = buildMonthlyCashflow(source, forecast);
    const baseline = buildMonthlyCashflow(CF_BOOK, forecast);
    expect(changed.rows.find((row) => row.key === "out:investing")?.values).toContain(110_000n);
    expect(changed.columns.map((month) => month.closing)).toEqual(
      baseline.columns.map((month) => month.closing),
    );
  });
});
