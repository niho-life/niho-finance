import { describe, expect, it } from "vitest";
import {
  listMonthlyReviewItems,
  loadExpenseWaitCandidates,
  loadMonthlyReview,
  recordMonthlyWalletBalance,
  loadMonthlyBookChecks,
  saveMonthlyBookCheck,
  voidJournalEntryWithOpenDate,
  postSimpleEntry,
  previewFiscalYearPeriod,
  updateFiscalYearPeriod,
} from "../src";
import { toDbDate } from "../src/dates";
import { newId } from "../src/ids";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

describe.skipIf(!hasTestDatabase)("月次確認と会計期間", () => {
  it("reconciles an entered month-end balance and keeps later months independent", async () => {
    const prisma = testPrisma();
    const rollback = new Error("rollback monthly balance");
    await expect(
      prisma.$transaction(
        async (tx) => {
          const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "card" } });
          const actor = "fictional-balance@example.com";
          const initial = await loadMonthlyReview(tx, "2025-01-01", "2025-01-31", "2025-02-01");
          const ledger =
            initial.balanceRows.find(({ walletId }) => walletId === wallet.id)?.ledgerBalance ?? 0n;
          await recordMonthlyWalletBalance(tx, wallet.id, "2025-01-31", ledger.toString(), actor);
          const matched = await loadMonthlyReview(tx, "2025-01-01", "2025-01-31", "2025-02-01");
          expect(matched.balanceRows.find(({ walletId }) => walletId === wallet.id)).toMatchObject({
            manual: true,
            difference: 0n,
          });
          expect(matched.balances.some(({ walletId }) => walletId === wallet.id)).toBe(false);
          await recordMonthlyWalletBalance(
            tx,
            wallet.id,
            "2025-01-31",
            (ledger + 1n).toString(),
            actor,
          );
          const different = await loadMonthlyReview(tx, "2025-01-01", "2025-01-31", "2025-02-01");
          expect(
            different.balances.find(({ walletId }) => walletId === wallet.id)?.difference,
          ).toBe(1n);
          const next = await loadMonthlyReview(tx, "2025-02-01", "2025-02-28", "2025-03-01");
          expect(next.balanceRows.find(({ walletId }) => walletId === wallet.id)?.manual).toBe(
            false,
          );
          expect(
            await tx.auditLog.count({ where: { actor, action: "monthly_wallet_balance.record" } }),
          ).toBe(2);
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });
  it("keeps explanations without changing entries and drops corrected findings", async () => {
    const prisma = testPrisma();
    const rollback = new Error("rollback");
    await expect(
      prisma.$transaction(async (tx) => {
        const from = "2271-06-01" as const,
          to = "2271-06-30" as const;
        const actor = "tester@example.com";
        const year = await createFiscalYear(tx, {
          no: 9203,
          startDate: "2271-04-01",
          endDate: "2272-03-31",
        });
        const refs = await seededRefs(tx);
        const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
        const entry = await postSimpleEntry(
          tx,
          {
            type: "expense",
            entryDate: "2271-06-10",
            description: "架空のまとめ買い",
            segmentId: refs.segment("corporate"),
            accountId: refs.account("5330"),
            amount: "100000",
            counterpart: `wallet:${wallet.id}`,
            taxCategoryCode: "purchase_10",
          },
          { actor },
        );
        const check = (await loadMonthlyBookChecks(tx, from, to)).open.find(
          (row) => row.kind === "supplies" && row.entryId === entry.id,
        );
        expect(check?.amount).toBe(100_000n);
        const id = { kind: "supplies" as const, target: check!.key, from, to };
        await saveMonthlyBookCheck(
          tx,
          { ...id, confirmed: true, reason: "架空の消耗品をまとめて購入" },
          actor,
        );
        expect((await loadMonthlyBookChecks(tx, from, to)).confirmed).toContainEqual(
          expect.objectContaining({ key: check!.key, reason: "架空の消耗品をまとめて購入" }),
        );
        expect(await tx.journalEntry.count({ where: { fiscalYearId: year.id } })).toBe(1);
        expect(
          await tx.auditLog.findFirst({ where: { action: "review_check.confirm", actor } }),
        ).toBeTruthy();
        await voidJournalEntryWithOpenDate(tx, entry.id, { reason: "架空データの取消" }, { actor });
        expect(
          (await loadMonthlyBookChecks(tx, from, to)).confirmed.some(
            (row) => row.key === check!.key,
          ),
        ).toBe(false);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("対象月と日付未入力の確認項目を同じ条件で集計する", async () => {
    const rollback = new Error("rollback");
    const prisma = testPrisma();
    await expect(
      prisma.$transaction(
        async (tx) => {
          const from = "2800-06-01",
            to = "2800-06-30",
            today = "2800-07-01";
          const baseline = await loadMonthlyReview(tx, from, to, today);
          const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
          const statementIds: string[] = [];
          for (const date of ["2800-06-10", "2800-07-10"] as const) {
            const id = newId();
            await tx.walletTransaction.create({
              data: {
                id,
                walletId: wallet.id,
                txnDate: toDbDate(date),
                amount: -1100n,
                descriptionRaw: "架空の明細",
                externalId: id,
              },
            });
            statementIds.push(id);
          }
          const documentIds: string[] = [];
          for (const date of ["2800-06-15", "2800-07-15", null] as const) {
            const id = newId();
            await tx.document.create({
              data: {
                id,
                kind: "receipt",
                source: "upload",
                storageKey: id,
                sha256: "a".repeat(64),
                mime: "application/pdf",
                byteSize: 1,
                uploadedBy: "tester@example.com",
                txnDate: date ? toDbDate(date) : null,
              },
            });
            documentIds.push(id);
          }
          const waitId = newId();
          await tx.expenseWait.create({
            data: {
              id: waitId,
              requestId: waitId,
              walletId: wallet.id,
              spentOn: toDbDate("2800-06-20"),
              amount: 1100n,
              description: "架空の経費",
              formData: {},
              createdBy: "tester@example.com",
            },
          });
          const review = await loadMonthlyReview(tx, from, to, today);
          expect(review.statements).toBe(baseline.statements + 1);
          expect(review.evidence).toBe(baseline.evidence + 2);
          expect(review.waiting).toBe(baseline.waiting + 1);
          const statements = await listMonthlyReviewItems(tx, "statements", from, to, 1);
          expect(statements.rows.find((row) => row.id === statementIds[0])?.href).toBe(
            `/actions/statements?wallet=${wallet.id}&item=${statementIds[0]}`,
          );
          expect(statements.rows.some((row) => row.id === statementIds[1])).toBe(false);
          const evidence = await listMonthlyReviewItems(tx, "evidence", from, to, 1);
          const evidenceIds = evidence.rows.map((row) => row.id);
          for (let page = 2; page <= evidence.pageCount; page++) {
            const next = await listMonthlyReviewItems(tx, "evidence", from, to, page);
            evidenceIds.push(...next.rows.map((row) => row.id));
          }
          expect(evidenceIds).toEqual(expect.arrayContaining([documentIds[0], documentIds[2]]));
          expect(evidenceIds).not.toContain(documentIds[1]);
          const waiting = await listMonthlyReviewItems(tx, "waiting", from, to, 999);
          expect(waiting.page).toBe(waiting.pageCount);
          expect(waiting.rows.some((row) => row.id === waitId)).toBe(true);
          expect(waiting.rows.find((row) => row.id === waitId)?.href).toBe(
            `/expenses/waiting?id=${waitId}`,
          );
          expect((await loadExpenseWaitCandidates(tx, waitId))?.id).toBe(waitId);
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });

  it("期間と決算月を監査付きで更新し、仕訳をまたぐ変更と締め済みの変更を拒否する", async () => {
    const rollback = new Error("rollback");
    const prisma = testPrisma();
    await expect(
      prisma.$transaction(
        async (tx) => {
          const refs = await seededRefs(tx);
          const year = await createFiscalYear(tx, {
            no: 9901,
            startDate: "2800-04-01",
            endDate: "2801-03-31",
          });
          const input = { id: year.id, endDate: "2800-12-31" };
          expect(await previewFiscalYearPeriod(tx, input)).toMatchObject({
            endMonth: 12,
            blockedReason: null,
          });
          await updateFiscalYearPeriod(tx, input, { actor: "tester@example.com" });
          expect(await tx.company.findFirstOrThrow()).toMatchObject({ fiscalYearStartMonth: 1 });
          expect(
            await tx.auditLog.count({
              where: { entityId: year.id, action: "fiscal_year.period_update" },
            }),
          ).toBe(1);
          const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
          await postSimpleEntry(
            tx,
            {
              type: "expense",
              entryDate: "2800-11-05",
              description: "架空の経費",
              counterpart: `wallet:${wallet.id}`,
              accountId: refs.account("5360"),
              amount: "1,100",
              taxCategoryCode: "purchase_10",
              segmentId: refs.segment("platform"),
              partnerId: "",
              memoTagIds: [],
            },
            { actor: "tester@example.com" },
          );
          const shorten = { id: year.id, endDate: "2800-10-31" };
          expect(await previewFiscalYearPeriod(tx, shorten)).toMatchObject({ affectedEntries: 1 });
          await expect(
            updateFiscalYearPeriod(tx, shorten, { actor: "tester@example.com" }),
          ).rejects.toThrow("変更範囲に仕訳があります");
          await tx.fiscalYear.update({
            where: { id: year.id },
            data: { lockedThrough: toDbDate("2800-04-30") },
          });
          expect((await previewFiscalYearPeriod(tx, input)).blockedReason).toContain("締め");
          await expect(
            updateFiscalYearPeriod(tx, input, { actor: "tester@example.com" }),
          ).rejects.toThrow("締め");
          await tx.fiscalYear.update({ where: { id: year.id }, data: { lockedThrough: null } });
          await createFiscalYear(tx, { no: 9902, startDate: "2801-01-01", endDate: "2801-12-31" });
          expect((await previewFiscalYearPeriod(tx, input)).blockedReason).toContain("第 9902 期");
          await expect(
            updateFiscalYearPeriod(tx, input, { actor: "tester@example.com" }),
          ).rejects.toThrow("第 9902 期");
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
