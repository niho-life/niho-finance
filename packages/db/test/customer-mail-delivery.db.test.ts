import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createInvoiceDraft,
  customerMailReturns,
  customerReplyTo,
  finishCustomerDelivery,
  finishInvoiceMail,
  finishReceiptMail,
  reserveReceiptMail,
  resolveReceiptMail,
  issueInvoice,
  issueReceipt,
  loadActionCenter,
  loadInvoiceHistory,
  recordDeliveryReport,
  recordInvoicePayment,
  recordOtherDelivery,
  reserveInvoiceMail,
  saveCustomerReplyTo,
  startCustomerDelivery,
  voidInvoice,
  type Tx,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const options = { actor: "owner@example.com" };
const mail = { to: ["buyer@example.test"], cc: ["copy@example.test"] };
const failure = { action: "failed", status: "5.2.2", address: mail.to[0]! };
const rollback = new Error("rollback");
async function withInvoice(test: (db: Tx, invoiceId: string) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (db) => {
        await createFiscalYear(db, { no: 1654, startDate: "3654-04-01", endDate: "3655-03-31" });
        const partner = await db.partner.findFirstOrThrow({ where: { kind: "customer" } });
        const draft = await createInvoiceDraft(
          db,
          {
            docType: "invoice",
            partnerId: partner.id,
            issueDate: "3654-06-01",
            dueDate: "",
            pricesIncludeTax: false,
            note: "",
            revenueAccountId: "",
            segmentId: "",
            lines: [
              { name: "架空作業", quantity: "1", unitPrice: "1000", taxCategoryCode: "sales_10" },
            ],
          },
          options,
        );
        await issueInvoice(db, draft.id, options);
        await test(db, draft.id);
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}

async function send(db: Tx, invoiceId: string) {
  const key = randomUUID();
  const invoice = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
  expect(
    await reserveInvoiceMail(
      db,
      invoiceId,
      {
        key,
        pdfDocumentId: invoice.pdfDocumentId,
        review: { mode: "detail", sentAt: invoice.sentAt?.toISOString() ?? null },
      },
      options,
    ),
  ).toBe("reserved");
  const deliveryId = await startCustomerDelivery(db, { invoiceId }, mail, options);
  const messageId = deliveryId + "@example.test";
  await finishCustomerDelivery(db, { invoiceId }, deliveryId, "<" + messageId + ">", options);
  await finishInvoiceMail(
    db,
    invoiceId,
    key,
    {
      status: "succeeded",
      sentTo: mail.to.join(", "),
      cc: mail.cc,
      subject: "架空の請求書",
    },
    options,
  );
  return { deliveryId, messageId, recipients: [failure] };
}

describe.skipIf(!hasTestDatabase)("customer mail delivery", () => {
  it("audits a single optional reply address", () =>
    withInvoice(async (db) => {
      await saveCustomerReplyTo(db, " reply@example.test ", options);
      expect(await customerReplyTo(db)).toBe("reply@example.test");
      await expect(
        saveCustomerReplyTo(db, "a@example.test,b@example.test", options),
      ).rejects.toThrow();
      await saveCustomerReplyTo(db, "", options);
      expect(await customerReplyTo(db)).toBeNull();
      expect(
        await db.auditLog.findFirst({
          where: { action: "company.update", actor: options.actor },
          orderBy: { at: "desc" },
        }),
      ).toMatchObject({ after: { customerReplyTo: null } });
    }));

  it("matches only failed recipients and clears the action after a reviewed resend", () =>
    withInvoice(async (db, invoiceId) => {
      const report = await send(db, invoiceId);
      const before = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      const actions = async () =>
        (await loadActionCenter(db, "3654-06-10")).items.filter(
          (item) => item.key === "customer-mail:" + report.deliveryId,
        );
      for (const invalid of [
        { ...report, deliveryId: randomUUID() },
        { ...report, recipients: [{ ...failure, address: "stranger@example.test" }] },
        {
          ...report,
          recipients: [
            { ...failure, action: "delayed" },
            { ...failure, action: "delivered" },
          ],
        },
      ])
        expect(await recordDeliveryReport(db, invalid, options)).toBe(0);
      expect(await actions()).toEqual([]);
      expect(await recordDeliveryReport(db, report, options)).toBe(1);
      expect(await recordDeliveryReport(db, report, options)).toBe(0);
      expect(await actions()).toMatchObject([
        {
          title: "メールが届いていません",
          href: "/invoices/" + invoiceId,
          detail: "buyer@example.test · 相手の受信箱が受け取れません",
        },
      ]);
      expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toEqual(before);
      expect(
        (await loadInvoiceHistory(db, invoiceId)).filter(
          (row) => row.action === "customer_mail.failed",
        ),
      ).toHaveLength(1);
      await send(db, invoiceId);
      expect(await actions()).toEqual([]);
      await recordDeliveryReport(db, report, options);
      expect(await actions()).toEqual([]);
    }));

  it("uses Message-ID for a CC failure and accepts a hand delivery", () =>
    withInvoice(async (db, invoiceId) => {
      const report = await send(db, invoiceId);
      await recordDeliveryReport(
        db,
        {
          ...report,
          deliveryId: null,
          recipients: [
            { ...failure, action: "delivered" },
            { ...failure, address: mail.cc[0]!, status: "5.7.1" },
          ],
        },
        options,
      );
      expect(await customerMailReturns(db, { invoiceId })).toMatchObject([
        {
          title: "CC のメールが届いていません",
          detail: "copy@example.test · 相手のサーバーに断られました",
        },
      ]);
      await recordOtherDelivery(db, { invoiceId }, options);
      expect(await customerMailReturns(db, { invoiceId })).toEqual([]);
    }));

  it("hides the notice for a void document", () =>
    withInvoice(async (db, invoiceId) => {
      await recordDeliveryReport(db, await send(db, invoiceId), options);
      await voidInvoice(db, invoiceId, { reason: "架空の取消" }, options);
      expect(await customerMailReturns(db, { invoiceId })).toEqual([]);
    }));

  it("hides the paid invoice but keeps a separate receipt notice", () =>
    withInvoice(async (db, invoiceId) => {
      await recordDeliveryReport(db, await send(db, invoiceId), options);
      const wallet = await db.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } });
      const invoice = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      await recordInvoicePayment(
        db,
        invoiceId,
        {
          paidOn: "3654-06-20",
          walletId: wallet.id,
          amount: String(invoice.total),
          fee: "",
          walletTransactionId: "",
        },
        options,
      );
      expect(await customerMailReturns(db, { invoiceId })).toEqual([]);
      const receipt = await issueReceipt(
        db,
        invoiceId,
        { issueDate: "3654-06-21", proviso: "" },
        { ...options, today: "3654-06-21" },
      );
      const target = { receiptId: receipt.id };
      const key = randomUUID();
      const review = { ...options, pdfDocumentId: receipt.pdfDocumentId, to: mail.to[0]! };
      expect(await reserveReceiptMail(db, receipt.id, key, review)).toBe("reserved");
      const deliveryId = await startCustomerDelivery(db, target, mail, options);
      await finishCustomerDelivery(db, target, deliveryId, null, options);
      await finishReceiptMail(
        db,
        receipt.id,
        key,
        { status: "succeeded", to: mail.to[0]!, subject: "領収書" },
        options,
      );
      await recordDeliveryReport(
        db,
        { deliveryId, messageId: null, recipients: [failure] },
        options,
      );
      expect(await customerMailReturns(db, target)).toMatchObject([{ docType: "receipt" }]);
      const retry = { ...review, retryId: deliveryId };
      const second = randomUUID();
      expect(await reserveReceiptMail(db, receipt.id, second, review)).toBe("sent");
      expect(await reserveReceiptMail(db, receipt.id, second, retry)).toBe("reserved");
      expect(await reserveReceiptMail(db, receipt.id, randomUUID(), retry)).toBe("pending");
      const next = await startCustomerDelivery(db, target, mail, options);
      await finishCustomerDelivery(db, target, next, null, options);
      await finishReceiptMail(
        db,
        receipt.id,
        second,
        { status: "succeeded", to: mail.to[0]!, subject: "領収書" },
        options,
      );
      expect(await customerMailReturns(db, target)).toEqual([]);
      expect(await reserveReceiptMail(db, receipt.id, randomUUID(), retry)).toBe("changed");
      await recordDeliveryReport(
        db,
        { deliveryId: next, messageId: null, recipients: [failure] },
        options,
      );
      const confirmedKey = randomUUID();
      expect(
        await reserveReceiptMail(db, receipt.id, confirmedKey, { ...review, retryId: next }),
      ).toBe("reserved");
      await startCustomerDelivery(db, target, mail, options, confirmedKey);
      await finishReceiptMail(db, receipt.id, confirmedKey, { status: "uncertain" }, options);
      await resolveReceiptMail(db, receipt.id, confirmedKey, true, options);
      const confirmed = await db.customerMailDelivery.findUniqueOrThrow({
        where: { id: confirmedKey },
      });
      expect(confirmed.sentAt).not.toBeNull();
      expect(await customerMailReturns(db, target)).toEqual([]);
      await recordDeliveryReport(
        db,
        { deliveryId: confirmedKey, messageId: null, recipients: [failure] },
        options,
      );
      expect(await customerMailReturns(db, target)).toMatchObject([{ id: confirmedKey }]);
    }));
});
