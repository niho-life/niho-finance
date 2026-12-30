import { FILING_DEADLINE_KEY, FILING_PREPARATION, FILING_TASK_GROUPS } from "@niho-finance/reports";
import { addDays } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  closeYear,
  fromDbDate,
  loadFilingWorkflow,
  saveCorporateFilingInputs,
  saveFilingWorkflow,
  saveLocalTax,
  saveStatementSettings,
  startYearEnd,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const options = { actor: "owner@example.com" };

describe.skipIf(!hasTestDatabase)("申告の済みと受信通知", () => {
  it("keeps a saved interim amount when the interim input is hidden", async () => {
    const rollback = new Error("restore the seed");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const { id } = await tx.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
        await saveCorporateFilingInputs(tx, id, { interimAssessed: { corporate: "100" } }, options);
        await saveCorporateFilingInputs(
          tx,
          id,
          { interestTax: "0" },
          { ...options, preserveInterimAssessed: true },
        );
        expect(await tx.fiscalYear.findUniqueOrThrow({ where: { id } })).toMatchObject({
          filingInputs: { interestTax: "0", interimAssessed: { corporate: "100" } },
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("requires checks, audits the task marks, and updates the deadlines when the PDF receipts are saved", async () => {
    const rollback = new Error("restore the seed");
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          const year = await tx.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
          await saveLocalTax(
            tx,
            {
              prefecture: { name: "架空県", perCapitaAnnual: "20000", corporateTaxRateBp: 100 },
              municipality: { name: "見本市", perCapitaAnnual: "50000", corporateTaxRateBp: 600 },
            },
            options,
          );
          await expect(
            saveFilingWorkflow(
              tx,
              year.id,
              { kind: "task", key: "corporate-financials", checked: true },
              options,
            ),
          ).rejects.toThrow("会計期間を締めてから");
          await startYearEnd(
            tx,
            year.id,
            {},
            {
              ...options,
              today: addDays(fromDbDate(year.endDate), 1),
            },
          );
          await closeYear(tx, year.id, {}, options);
          await expect(
            saveFilingWorkflow(
              tx,
              year.id,
              { kind: "task", key: "corporate-financials", checked: true },
              options,
            ),
          ).rejects.toThrow("検算");
          await saveCorporateFilingInputs(
            tx,
            year.id,
            { confirmedAdjustments: true, confirmedMeals: true, interestTax: "0", taxPayments: [] },
            options,
          );
          const workflow = await loadFilingWorkflow(tx, year.id);
          expect(workflow?.checks.filter((row) => row.status !== "match")).toEqual([]);
          let index = 0;
          for (const item of FILING_PREPARATION) {
            await saveFilingWorkflow(
              tx,
              year.id,
              { kind: "preparation", key: item.key, checked: true },
              options,
            );
          }
          await saveStatementSettings(
            tx,
            year.id,
            { shareholdersMeetingOn: "2027-05-28" },
            options,
          );
          for (const group of FILING_TASK_GROUPS.filter((item) => item.key !== "consumption")) {
            for (const task of group.tasks) {
              await saveFilingWorkflow(
                tx,
                year.id,
                { kind: "task", key: task.key, checked: true },
                options,
              );
            }
          }
          for (const scope of ["corporate", "prefecture", "municipality"] as const) {
            index += 1;
            const documentId = `fictional-filing-receipt-${index}`;
            await tx.document.create({
              data: {
                id: documentId,
                storageKey: `fictional/${documentId}.pdf`,
                sha256: String(index).padStart(64, "0"),
                mime: "application/pdf",
                byteSize: 64,
                originalName: "架空の受信通知.pdf",
                kind: "other",
                uploadedBy: options.actor,
                source: "upload",
              },
            });
            await saveFilingWorkflow(
              tx,
              year.id,
              { kind: "receipt", key: scope, documentId },
              options,
            );
          }
          expect(
            await tx.document.count({
              where: { id: { startsWith: "fictional-filing-receipt-" }, expenseDecision: false },
            }),
          ).toBe(3);
          const annual = (key: string) =>
            tx.calendarItem.findUniqueOrThrow({
              where: { fiscalYearId_ruleKey: { fiscalYearId: year.id, ruleKey: key } },
            });
          expect((await annual(FILING_DEADLINE_KEY)).completedBy).toBe(options.actor);
          expect((await annual("annual.tax-return")).completedAt).toBeNull();
          await saveFilingWorkflow(tx, year.id, { kind: "paid", checked: true }, options);
          expect((await annual("annual.tax-return")).completedBy).toBe(options.actor);
          expect(
            await tx.auditLog.count({
              where: { entityId: year.id, action: "filing.task.update", actor: options.actor },
            }),
          ).toBe(9);
          expect(
            await tx.auditLog.count({
              where: { entityId: year.id, action: "filing.receipt.update", actor: options.actor },
            }),
          ).toBe(3);
          expect((await loadFilingWorkflow(tx, year.id))?.progress.method).toBe("self");
          await saveFilingWorkflow(
            tx,
            year.id,
            { kind: "method", method: "tax_accountant" },
            options,
          );
          expect((await loadFilingWorkflow(tx, year.id))?.progress).toMatchObject({
            method: "tax_accountant",
            paid: { by: options.actor },
          });
          expect(
            await tx.auditLog.count({
              where: { entityId: year.id, action: "filing.method.update", actor: options.actor },
            }),
          ).toBe(1);
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
