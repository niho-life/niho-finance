import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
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
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs } from "./support/refs";

describe.skipIf(!hasTestDatabase)("bank transfer batches", () => {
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
