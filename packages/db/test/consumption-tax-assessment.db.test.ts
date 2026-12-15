import { inclusiveTaxAmount } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  completeCalendarItem,
  getCompany,
  listFiscalYears,
  loadConsumptionTaxAssessments,
  postJournalEntryInTransaction,
  saveFiscalYearInvoiceRegistration,
  syncCalendarItems,
  voidJournalEntryInTransaction,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

describe.skipIf(!hasTestDatabase)("consumption tax assessments and their filings", () => {
  it("uses actual sales and adjusts open filings while retaining completed ones", async () => {
    const db = testPrisma();
    const rollback = new Error("roll back assessment fixtures");
    const options = { actor: "fictional-tax@example.com" };
    await expect(
      db.$transaction(
        async (tx) => {
          const first = await createFiscalYear(tx, {
            no: 21501,
            startDate: "2238-11-02",
            endDate: "2239-03-31",
          });
          const second = await createFiscalYear(tx, {
            no: 21502,
            startDate: "2239-04-01",
            endDate: "2240-03-31",
          });
          const third = await createFiscalYear(tx, {
            no: 21503,
            startDate: "2240-04-01",
            endDate: "2241-03-31",
          });
          const refs = await seededRefs(tx);
          const company = await getCompany(tx);
          const load = async () =>
            (await loadConsumptionTaxAssessments(tx, await listFiscalYears(tx), company)).years;
          expect((await load())[second.id]).toMatchObject({ taxable: false, specific: null });
          await saveFiscalYearInvoiceRegistration(
            tx,
            { id: second.id, value: "registered" },
            options,
          );
          expect((await load())[second.id]).toMatchObject({ taxable: true, registered: true });
          await saveFiscalYearInvoiceRegistration(
            tx,
            { id: second.id, value: "unregistered" },
            options,
          );

          const amount = 4_500_000n;
          const sale = await postJournalEntryInTransaction(
            tx,
            {
              fiscalYearId: first.id,
              entryDate: "2239-01-01",
              description: "架空売上",
              kind: "normal",
              sourceKind: "manual",
              lines: [
                {
                  side: "debit",
                  accountId: refs.account("1100"),
                  subAccountId: refs.subAccount("架空銀行 普通"),
                  amount,
                  taxCategoryCode: "na",
                  taxAmount: 0n,
                },
                {
                  side: "credit",
                  accountId: refs.account("4010"),
                  amount,
                  taxCategoryCode: "sales_10",
                  taxAmount: inclusiveTaxAmount(amount, 10),
                  segmentId: refs.segment("kamakura"),
                },
              ],
            },
            options,
          );
          expect((await load())[third.id]).toMatchObject({
            taxable: true,
            basis: { sales: 4_500_000n, months: 5, annualized: 10_800_000n },
            specific: { sales: 0n },
          });
          await syncCalendarItems(tx, options);
          const filings = await tx.calendarItem.findMany({
            where: { fiscalYearId: third.id, ruleKey: { startsWith: "consumption-tax." } },
            orderBy: { ruleKey: "asc" },
          });
          expect(
            filings.map((item) => [item.ruleKey, item.dueDate.toISOString().slice(0, 10)]),
          ).toEqual([
            ["consumption-tax.basis-notice", "2239-05-31"],
            ["consumption-tax.simplified-election", "2240-03-31"],
          ]);
          await completeCalendarItem(tx, filings[0]!.id, options);
          await voidJournalEntryInTransaction(tx, sale.id, {
            ...options,
            reason: "架空売上の取消",
            date: "2239-01-01",
          });
          expect((await load())[third.id]?.taxable).toBe(false);
          await syncCalendarItems(tx, options);
          expect(await tx.calendarItem.findUnique({ where: { id: filings[0]!.id } })).toMatchObject(
            { completedBy: options.actor },
          );
          expect(await tx.calendarItem.findUnique({ where: { id: filings[1]!.id } })).toBeNull();

          const nextAmount = 11_000_000n;
          await postJournalEntryInTransaction(
            tx,
            {
              fiscalYearId: second.id,
              entryDate: "2239-12-01",
              description: "架空の翌期判定売上",
              kind: "normal",
              sourceKind: "manual",
              lines: [
                {
                  side: "debit",
                  accountId: refs.account("1100"),
                  subAccountId: refs.subAccount("架空銀行 普通"),
                  amount: nextAmount,
                  taxCategoryCode: "na",
                  taxAmount: 0n,
                },
                {
                  side: "credit",
                  accountId: refs.account("4010"),
                  amount: nextAmount,
                  taxCategoryCode: "sales_10",
                  taxAmount: inclusiveTaxAmount(nextAmount, 10),
                  segmentId: refs.segment("kamakura"),
                },
              ],
            },
            options,
          );
          await syncCalendarItems(tx, options);
          const planned = await tx.calendarItem.findFirstOrThrow({
            where: {
              fiscalYearId: third.id,
              ruleKey: "consumption-tax.proposed.21504.simplified-election",
            },
          });
          expect(planned.dueDate.toISOString().slice(0, 10)).toBe("2241-03-31");
          await completeCalendarItem(tx, planned.id, options);
          const fourth = await createFiscalYear(tx, {
            no: 21504,
            startDate: "2241-04-01",
            endDate: "2242-03-31",
          });
          await syncCalendarItems(tx, options);
          expect(
            await tx.calendarItem.findUniqueOrThrow({ where: { id: planned.id } }),
          ).toMatchObject({
            fiscalYearId: fourth.id,
            ruleKey: "consumption-tax.simplified-election",
            completedBy: options.actor,
          });
          throw rollback;
        },
        { timeout: 15_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
