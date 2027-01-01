import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  cancelPayablePayment,
  createPartner,
  createWallet,
  getPayableDetail,
  listCalendarItems,
  loadActionCenter,
  loadFeeReports,
  loadWithholdingSlipValues,
  newId,
  payPayable,
  registerDocument,
  registerPayable,
  savePartnerContact,
  savePartnerPaymentSettings,
  updatePayableWithholding,
} from "../src";
import { payableFeePreview } from "../src/payable-withholding";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const actor = "fictional-fees@example.com";
const options = { actor };
const date = "2142-05-20";

describe.skipIf(!hasTestDatabase)("fees withheld from payables", () => {
  it("restores the original taxable lines and rejects a charge without taxable lines", async () => {
    const rollback = new Error("fixture complete");
    await expect(
      testPrisma().$transaction(async (db) => {
        const refs = await seededRefs(db);
        const partner = await db.partner.create({
          data: { id: newId(), name: "架空の制作所", kind: "vendor" },
        });
        for (const taxable of [true, false]) {
          const { document } = await registerDocument(
            db,
            {
              storageKey: `documents/2026/12/${newId()}.pdf`,
              originalName: "架空請求.pdf",
              kind: "invoice_in",
              source: "upload",
              mime: "application/pdf",
              byteSize: 4096,
              sha256: randomBytes(32).toString("hex"),
            },
            options,
          );
          const line = { accountId: refs.account("5100"), taxCategoryCode: "purchase_10" };
          const registered = await registerPayable(
            db,
            {
              documentId: document.id,
              partnerId: partner.id,
              isIndividual: true,
              invoiceDate: "2026-12-01",
              dueDate: "2026-12-20",
              amount: "11000",
              walletId: "",
              lines: [
                { ...line, amount: "10000", withholding: taxable },
                { ...line, amount: "1000" },
              ],
              withholding: { kind: "none" },
            },
            options,
          );
          expect(
            await db.payableWithholding.count({
              where: { registrationEntryId: registered.entry.id },
            }),
          ).toBe(taxable ? 1 : 0);
          expect(await db.partner.findUniqueOrThrow({ where: { id: partner.id } })).toMatchObject({
            isIndividual: true,
          });
          expect(
            (await getPayableDetail(db, document.id, { today: "2026-12-20" }))?.withholding,
          ).toBeNull();
          if (taxable)
            expect(
              await db.payableWithholding.findUniqueOrThrow({
                where: { registrationEntryId: registered.entry.id },
              }),
            ).toMatchObject({ kind: "none" });
          const change = { kind: "creative" as const, baseAmount: "" };
          if (taxable) {
            await updatePayableWithholding(db, document.id, change, options);
            expect(
              (await getPayableDetail(db, document.id, { today: "2026-12-20" }))?.withholding,
            ).toMatchObject({ baseAmount: 10000n, withheld: 1021n, net: 9979n });
          } else {
            await expect(
              updatePayableWithholding(db, document.id, { ...change, baseAmount: "1000" }, options),
            ).rejects.toThrow("対象行");
          }
        }
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("carries a partner default through actual payment, reporting, deadlines and cancellation", async () => {
    const root = testPrisma();
    const rollback = new Error("fixture complete");
    await expect(
      root.$transaction(
        async (db) => {
          const refs = await seededRefs(db);
          await createFiscalYear(db, { no: 2142, startDate: "2142-04-01", endDate: "2143-03-31" });
          const partner = await createPartner(
            db,
            { name: "架空デザイン制作室", kind: "vendor" },
            options,
          );
          await savePartnerContact(
            db,
            partner.id,
            {
              legalName: "",
              recipientHonorific: "",
              contactName: "",
              address: "",
              email: "",
              isIndividual: "individual",
            },
            actor,
          );
          await savePartnerPaymentSettings(
            db,
            {
              partnerId: partner.id,
              closingDay: "",
              dueDay: "",
              dueMonths: "",
              withholdingKind: "creative",
              bankChange: "keep",
            },
            actor,
          );
          const wallet = await createWallet(
            db,
            { name: "架空報酬支払口座", kind: "bank" },
            options,
          );
          const { document } = await registerDocument(
            db,
            {
              storageKey: `documents/2142/05/${newId()}.pdf`,
              originalName: "架空報酬の請求書.pdf",
              kind: "invoice_in",
              source: "upload",
              mime: "application/pdf",
              byteSize: 4096,
              sha256: randomBytes(32).toString("hex"),
            },
            options,
          );
          const registered = await registerPayable(
            db,
            {
              documentId: document.id,
              partnerId: partner.id,
              invoiceDate: date,
              dueDate: date,
              amount: "110000",
              accountId: refs.account("5100"),
              taxCategoryCode: "purchase_10",
              segmentId: "",
              description: "",
              walletId: wallet.id,
            },
            options,
          );
          const rowBefore = await getPayableDetail(db, document.id, { today: date });
          expect(rowBefore?.withholding).toMatchObject({ withheld: 11_231n, net: 98_769n });
          // A plan saved before the company setting existed retains its approval.
          await db.payableWithholding.update({
            where: { registrationEntryId: registered.entry.id },
            data: { kind: "professional", specialDue: true },
          });
          await db.payrollSettings.upsert({
            where: { id: 1 },
            create: { id: 1 },
            update: { withholdingSpecialDue: null },
          });
          expect(
            await payableFeePreview(db, registered.entry.id, 110000n, 110000n, date),
          ).toMatchObject({ specialDue: true });
          await db.payrollSettings.update({
            where: { id: 1 },
            data: { withholdingSpecialDue: false },
          });
          expect(
            await payableFeePreview(db, registered.entry.id, 110000n, 110000n, date),
          ).toMatchObject({ specialDue: false });
          await db.payrollSettings.upsert({
            where: { id: 1 },
            create: { id: 1 },
            update: { withholdingSpecialDue: null },
          });
          await updatePayableWithholding(
            db,
            document.id,
            {
              kind: "unknown",
              baseAmount: "",
              overrideTax: "",
              specialDue: false,
              reason: "",
            },
            options,
          );
          const unresolved = await loadActionCenter(db, date);
          expect(
            unresolved.items.find((item) => item.key === `payable:${document.id}`)?.status,
          ).toBe("源泉徴収するか未定");
          await updatePayableWithholding(
            db,
            document.id,
            {
              kind: "creative",
              baseAmount: "100000",
              overrideTax: "",
              specialDue: true,
              reason: "",
            },
            options,
          );
          const first = await payPayable(
            db,
            document.id,
            {
              paidOn: date,
              walletId: wallet.id,
              amount: "49895",
              grossPayment: "55000",
              walletTransactionId: "",
            },
            options,
          );
          expect(first).toMatchObject({ state: "partial", applied: 55_000n, remaining: 55_000n });
          const second = await payPayable(
            db,
            document.id,
            {
              paidOn: date,
              walletId: wallet.id,
              amount: "49895",
              walletTransactionId: "",
            },
            options,
          );
          expect(second).toMatchObject({ state: "paid", applied: 55_000n, remaining: 0n });
          const lines = await db.journalLine.findMany({
            where: { journalEntryId: second.entry.id },
            include: { account: true, subAccount: true },
          });
          expect(lines.map((line) => [line.account.code, line.side, line.amount])).toContainEqual([
            "2300",
            "credit",
            5_105n,
          ]);
          expect(lines.find((line) => line.account.code === "2300")?.subAccount?.name).toBe(
            "源泉所得税",
          );
          expect(
            await db.feeWithholdingPayment.count({
              where: { registrationEntryId: registered.entry.id },
            }),
          ).toBe(2);
          const report = await loadFeeReports(db, 2142);
          const reported = report.aggregation.payees.find(
            (payee) => payee.partner.id === partner.id,
          );
          expect(reported).toBeDefined();
          expect(report.totals.total.withheld).toBe(10_210n);
          const paymentSlip = await loadWithholdingSlipValues(db, "2142-05");
          expect(paymentSlip?.other).toMatchObject({ pay: 110_000n, tax: 10_210n, headcount: 1 });
          expect(paymentSlip?.totals.taxDue).toBe(0n);
          const deadline = (await listCalendarItems(db))
            .flatMap((group) => group.open)
            .find((item) => item.id === "fees.withholding.2142-05");
          expect(deadline).toMatchObject({
            dueDate: "2142-06-10",
            note: "2 件 · 源泉所得税 10,210 円",
          });
          await cancelPayablePayment(
            db,
            document.id,
            { entryId: second.entry.id, reason: "架空の取引を再照合する" },
            options,
          );
          const after = await loadFeeReports(db, 2142);
          expect(after.totals.total.withheld).toBe(5_105n);
          const detailAfter = await getPayableDetail(db, document.id, { today: date });
          expect(detailAfter?.remaining).toBe(55_000n);
          expect(detailAfter?.payments[0]).toMatchObject({ amount: 49_895n, fee: 0n });
          // Keep the remaining withholding out of other files' ledger balance checks.
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
