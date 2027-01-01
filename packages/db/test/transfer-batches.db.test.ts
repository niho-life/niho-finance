// Requires features: books
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  applyOutgoingMatch,
  updatePayableWithholding,
  loadActionCenter,
  loadPayableHistory,
  voidJournalEntryWithOpenDate,
  cancelManualTradeSettlement,
  cancelManualOpenTrade,
  cancelPayable,
  SettingsError,
  loadOutgoingMatches,
  payPayable,
  cancelPayablePayment,
  reopenWalletTransaction,
  toDbDate,
  createTransferBatch,
  createWallet,
  downloadTransferBatch,
  getPayableDetail,
  loadTransferOptions,
  newId,
  registerDocument,
  registerPayable,
  savePartnerPaymentSettings,
} from "../src";
import { withdrawalFixture } from "./support/withdrawal";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

describe.skipIf(!hasTestDatabase)("bank transfer batches", () => {
  it("restores a manual trade and a payable together, including concurrent cancellation", async () => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "t", keys: { t: Buffer.alloc(32, 17).toString("base64url") } }),
    );
    try {
      const db = testPrisma();
      const actor = "fictional-transfer@example.com";
      // The race needs committed rows: they stay in a fiscal year far from the other tests, and
      // without the withholding whose deadline would stay in the calendar.
      const date = "2440-12-20";
      await createFiscalYear(db, { no: 540, startDate: "2440-04-01", endDate: "2441-03-31" });
      const { line, choice, documentId, firstId } = await db.$transaction(
        (tx) => withdrawalFixture(tx, actor, date, "manual", 21000n, false),
        { timeout: 15000 },
      );
      const groups = async () =>
        ((await loadOutgoingMatches(db, date, { statementIds: [line.id] })).get(line.id) ?? [])
          .filter((row) => row.kind === "group")
          .map((row) => row.id);
      expect(await groups()).toEqual([choice.id]);
      vi.stubEnv("NIHO_FINANCE_PERSONAL_DATA_KEYS", "");
      expect(await groups()).toEqual([]);
      vi.stubEnv(
        "NIHO_FINANCE_PERSONAL_DATA_KEYS",
        JSON.stringify({ active: "t", keys: { t: Buffer.alloc(32, 17).toString("base64url") } }),
      );
      for (const race of [false, true]) {
        await applyOutgoingMatch(db, line.id, choice, { actor });
        const settlement = await db.manualOpenTradeSettlement.findFirstOrThrow({
          where: { tradeId: firstId, reversalEntryId: null },
        });
        const cancel = () => cancelManualTradeSettlement(db, settlement.id, "訂正", { actor });
        if (race) {
          const results = await Promise.allSettled([
            cancel(),
            reopenWalletTransaction(db, line.id, { reason: "訂正" }, { actor }),
          ]);
          expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
          const rejected = results.find((row) => row.status === "rejected")!;
          const error: unknown = rejected.reason;
          expect(error).toBeInstanceOf(SettingsError);
          expect((error as SettingsError).message).toContain("画面を読み込み直してください");
        } else {
          await cancel();
        }
        expect(
          await db.manualOpenTrade.findUniqueOrThrow({ where: { id: firstId } }),
        ).toMatchObject({ balance: 11000n });
        expect((await getPayableDetail(db, documentId, { today: date }))?.remaining).toBe(10000n);
        expect(
          await db.walletTransaction.findUniqueOrThrow({ where: { id: line.id } }),
        ).toMatchObject({ status: "pending", journalEntryId: null });
        expect(
          await db.depositAllocation.count({ where: { statementId: line.id, cancelledAt: null } }),
        ).toBe(0);
      }
      await cancelManualOpenTrade(db, firstId, "試験の取消", { actor });
      await cancelPayable(db, documentId, { reason: "試験の取消" }, { actor });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses live open amounts, blocks missing accounts and keeps immutable encrypted files", async () => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "t", keys: { t: Buffer.alloc(32, 17).toString("base64url") } }),
    );
    try {
      const db = testPrisma();
      const rollback = new Error("roll back transfer fixtures");
      const actor = "fictional-transfer@example.com";
      await expect(
        db.$transaction(
          async (tx) => {
            const refs = await seededRefs(tx);
            const wallet = await createWallet(
              tx,
              { name: "架空の出金口座", kind: "bank" },
              { actor },
            );
            const partner = await tx.partner.create({
              data: { id: newId(), name: "架空の振込先", kind: "vendor" },
            });
            const { document } = await registerDocument(
              tx,
              {
                kind: "invoice_in",
                storageKey: `documents/2026/12/${newId()}.pdf`,
                mime: "application/pdf",
                byteSize: 2000,
                originalName: "架空振込.pdf",
                sha256: randomBytes(32).toString("hex"),
                source: "upload",
              },
              { actor },
            );
            await registerPayable(
              tx,
              {
                documentId: document.id,
                partnerId: partner.id,
                amount: "11000",
                invoiceDate: "2026-12-10",
                dueDate: "2026-12-20",
                accountId: refs.account("5100"),
                taxCategoryCode: "purchase_10",
                description: "",
                segmentId: "",
                walletId: "",
              },
              { actor },
            );
            const source = `payable:${document.id}`;
            const setup = {
              kind: "general" as const,
              walletId: wallet.id,
              expectedTotal: "11000",
              refs: [source],
              requestKey: randomUUID(),
              transferDate: "2026-12-20",
              sender: {
                clientCode: "0000012345",
                bankCode: "9998",
                branchCode: "998",
                accountNumber: "1230000",
                accountType: "ordinary" as const,
                holderKana: "ﾃｽﾄｲﾗｲﾆﾝ",
              },
            };
            expect(
              (await loadTransferOptions(tx, "general", undefined, [source])).rows[0]?.problem,
            ).toBe("振込先を登録");
            await expect(createTransferBatch(tx, setup, actor)).rejects.toThrow("振込先");
            await savePartnerPaymentSettings(
              tx,
              {
                partnerId: partner.id,
                closingDay: "",
                dueDay: "",
                dueMonths: "",
                withholdingKind: "",
                bankChange: "replace",
                bank: {
                  bankCode: "9997",
                  bankName: "架空銀行",
                  branchCode: "997",
                  branchName: "架空支店",
                  accountType: "ordinary",
                  accountNumber: "0000009",
                  holderKana: "ｶｸｳｳｹﾄﾘﾆﾝ",
                },
              },
              actor,
            );
            const id = await createTransferBatch(tx, setup, actor);
            expect(await createTransferBatch(tx, setup, actor)).toBe(id);
            await expect(
              createTransferBatch(tx, { ...setup, requestKey: randomUUID() }, actor),
            ).rejects.toThrow("作成済み");
            const downloaded = await downloadTransferBatch(tx, id, actor);
            expect(downloaded?.fileName).toBe("furikomi-20261220-1.txt");
            expect(downloaded?.bytes.subarray(0, 4).toString()).toBe("1210");
            expect(await getPayableDetail(tx, document.id, { today: "2026-12-15" })).toMatchObject({
              state: "unpaid",
              remaining: 11_000n,
            });
            const persisted = await tx.transferBatch.findUniqueOrThrow({ where: { id } });
            expect(persisted.encrypted).toMatch(/^v1[.]/);
            expect(persisted.encrypted).not.toContain("1230000");
            expect(
              await tx.auditLog.count({
                where: {
                  entityId: id,
                  action: { in: ["transfer_batch.create", "transfer_batch.download"] },
                },
              }),
            ).toBe(2);
            const second = await registerDocument(
              tx,
              {
                kind: "invoice_in",
                storageKey: `documents/2026/12/${newId()}.pdf`,
                mime: "application/pdf",
                byteSize: 2000,
                originalName: "架空振込二.pdf",
                sha256: randomBytes(32).toString("hex"),
                source: "upload",
              },
              { actor },
            );
            await tx.partner.update({
              where: { id: partner.id },
              data: { isIndividual: true, withholdingKind: "creative" },
            });
            await registerPayable(
              tx,
              {
                documentId: second.document.id,
                partnerId: partner.id,
                amount: "11000",
                invoiceDate: "2026-12-11",
                dueDate: "2026-12-25",
                walletId: "",
                withholding: { kind: "none", reason: "試験" },
                lines: [
                  {
                    accountId: refs.account("5100"),
                    taxCategoryCode: "purchase_10",
                    amount: "10000",
                    withholding: true,
                  },
                  {
                    accountId: refs.account("5100"),
                    taxCategoryCode: "purchase_10",
                    amount: "1000",
                  },
                ],
              },
              { actor },
            );
            await updatePayableWithholding(
              tx,
              second.document.id,
              { kind: "creative", baseAmount: "" },
              { actor },
            );
            const inputs = {
              ...setup,
              refs: [source, `payable:${second.document.id}`],
              expectedTotal: "20979",
              repeat: true,
            };
            const separate = await createTransferBatch(
              tx,
              { ...inputs, requestKey: randomUUID(), combine: false },
              actor,
            );
            expect(
              (await tx.transferBatch.findUniqueOrThrow({ where: { id: separate } })).count,
            ).toBe(2);
            const combined = await createTransferBatch(
              tx,
              { ...inputs, requestKey: randomUUID() },
              actor,
            );
            expect(
              (await tx.transferBatch.findUniqueOrThrow({ where: { id: combined } })).count,
            ).toBe(1);
            const line = await tx.walletTransaction.create({
              data: {
                id: newId(),
                walletId: wallet.id,
                amount: -20979n,
                txnDate: toDbDate("2026-12-20"),
                descriptionRaw: "振込",
                externalId: newId(),
              },
            });
            const choice = (
              await loadOutgoingMatches(tx, "2026-12-20", { statementIds: [line.id] })
            )
              .get(line.id)
              ?.find((row) => row.kind === "group");
            expect(choice?.parts).toHaveLength(2);
            expect(choice?.parts?.map((part) => part.amount).sort()).toEqual(["11000", "9979"]);
            expect(
              (await getPayableDetail(tx, second.document.id, { today: "2026-12-20" }))?.withholding
                ?.baseAmount,
            ).toBe(10000n);
            const detail = (id: string) => getPayableDetail(tx, id, { today: "2026-12-20" });
            for (const entrance of ["payable", "entry", "statement"]) {
              await applyOutgoingMatch(tx, line.id, choice!, { actor });
              const first = await detail(document.id);
              const other = await detail(second.document.id);
              expect(first?.remaining).toBe(0n);
              expect(other?.remaining).toBe(0n);
              const payment = first!.payments[0]!;
              expect(payment.withdrawalPayments).toHaveLength(2);
              const reason = "訂正";
              if (entrance === "payable")
                await cancelPayablePayment(
                  tx,
                  document.id,
                  { entryId: payment.entryId, reason },
                  { actor },
                );
              else if (entrance === "entry")
                await voidJournalEntryWithOpenDate(
                  tx,
                  other!.payments[0]!.entryId,
                  { reason },
                  { actor },
                );
              else await reopenWalletTransaction(tx, line.id, { reason }, { actor });
              expect(
                await tx.walletTransaction.findUniqueOrThrow({ where: { id: line.id } }),
              ).toMatchObject({
                status: "pending",
                journalEntryId: null,
                settledAt: null,
              });
              expect(
                await tx.depositAllocation.count({
                  where: { statementId: line.id, cancelledAt: null },
                }),
              ).toBe(0);
              expect(
                await tx.journalEntry.count({
                  where: { reversalOfId: { in: [payment.entryId, other!.payments[0]!.entryId] } },
                }),
              ).toBe(2);
              expect((await detail(document.id))?.remaining).toBe(11000n);
              expect((await detail(second.document.id))?.remaining).toBe(11000n);
              for (const id of [document.id, second.document.id])
                expect((await loadPayableHistory(tx, id)).at(-1)).toMatchObject({
                  action: "payable.cancel_payment",
                  via: "statement",
                });
            }
            await updatePayableWithholding(
              tx,
              second.document.id,
              { kind: "creative", baseAmount: "9000" },
              { actor },
            );
            expect(
              (await loadOutgoingMatches(tx, "2026-12-20", { statementIds: [line.id] }))
                .get(line.id)
                ?.some((row) => row.kind === "group"),
            ).toBeFalsy();
            expect((await loadActionCenter(tx, "2026-12-20")).items).toContainEqual(
              expect.objectContaining({ key: "payable:" + second.document.id }),
            );
            await updatePayableWithholding(
              tx,
              second.document.id,
              { kind: "creative", baseAmount: "10000" },
              { actor },
            );
            await payPayable(
              tx,
              document.id,
              { paidOn: "2026-12-20", amount: "1000", walletId: wallet.id },
              { actor },
            );
            await expect(applyOutgoingMatch(tx, line.id, choice!, { actor })).rejects.toThrow(
              /残額/,
            );
            throw rollback;
          },
          { timeout: 15_000 },
        ),
      ).rejects.toBe(rollback);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
