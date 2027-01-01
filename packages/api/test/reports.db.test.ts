// Requires features: books
import { loadReportSource, postJournalEntry, type PrismaClient } from "@niho-finance/db";
import { buildTrialBalance } from "@niho-finance/reports";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasTestDatabase } from "../../db/test/support/database";
import { testPrisma } from "../../db/test/support/prisma";
import { createFiscalYear, seededRefs } from "../../db/test/support/refs";
import { newIntegration, setExternalApi, testApi } from "./support/api";

describe.skipIf(!hasTestDatabase)("API: 試算表", () => {
  let db: PrismaClient;
  let api: ReturnType<typeof testApi>;
  let payrollKey: string;
  beforeAll(async () => {
    db = testPrisma();
    await createFiscalYear(db, { no: 563, startDate: "2365-04-01", endDate: "2366-03-31" });
    await setExternalApi(db, true);
    api = testApi(db);
    api.useKey((await newIntegration(db, "試算表の検査", ["reports:read"])).key);
    payrollKey = (await newIntegration(db, "試算表と給与の検査", ["reports:read", "payroll:read"]))
      .key;
    const refs = await seededRefs(db);
    await postJournalEntry(
      db,
      {
        entryDate: "2365-05-01",
        kind: "normal",
        sourceKind: "payroll",
        description: "架空の給与",
        lines: [
          {
            side: "debit",
            accountId: refs.account("2100"),
            amount: 800n,
            taxCategoryCode: "na",
            taxAmount: 0n,
          },
          {
            side: "credit",
            accountId: refs.account("2110"),
            amount: 800n,
            taxCategoryCode: "na",
            taxAmount: 0n,
          },
        ],
      },
      { actor: "system" },
    );
  });
  afterAll(() => setExternalApi(db, false));
  it("給与権限の有無にかかわらず画面の試算表と一致する", async () => {
    for (const key of [undefined, payrollKey]) {
      const source = await loadReportSource(db, { payrollDetail: !!key });
      const fiscalYear = source.fiscalYears.find((year) => year.no === 563)!;
      const report = buildTrialBalance(source, {
        fiscalYear,
        preset: "year",
        from: fiscalYear.startDate,
        to: fiscalYear.endDate,
        segmentId: null,
      });
      const rows = [...report.balanceSheet.rows, ...report.incomeStatement.rows].filter(
        (row) => row.kind === "account",
      );
      const accounts = rows.map(({ code, label, value }) => ({
        accountCode: code,
        name: label,
        opening: Number(value.opening),
        debit: Number(value.debit),
        credit: Number(value.credit),
        closing: Number(value.balance),
      }));
      const response = await api.call("GET", "/reports/trial-balance?fiscalYearNo=563", { key });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ accounts });
      expect(
        (await api.call("GET", "/reports/trial-balance?from=2365-04-01&to=2366-03-31", { key }))
          .body,
      ).toEqual(response.body);
    }
  });
});
