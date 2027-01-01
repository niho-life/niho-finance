// Requires features: invoicing journal-export
import { postInvoicePaymentInTransaction } from "../src/invoices";
import { expect, it, vi } from "vitest";
import { invoicing } from "../src/features/invoicing";
import { journalExport } from "../src/features/journal-export";
import { hasTestDatabase } from "./support/database";
import {
  day,
  owner,
  registerCompany,
  setupAccounting,
  withFeatureDatabase,
} from "./support/feature-database";

import {
  cancelInvoicePayment,
  newId,
  toDbDate,
  createInvoiceDraft,
  createPartner,
  getCompanyFeatures,
  issueInvoice,
  issueReceipt,
  recordInvoicePayment,
} from "../src";
import { exportPending } from "./support/feature-exports";

vi.mock("../src/features", () => ({
  get features() {
    return [invoicing, journalExport];
  },
}));

it.skipIf(!hasTestDatabase)("請求だけで見積から混合税率の請求・入金・領収書・仕訳を扱う", () =>
  withFeatureDatabase("invoicing_only", async (db) => {
    const registration = `T${"9".repeat(13)}`;
    await registerCompany(db, registration);
    const wallet = await setupAccounting(db);
    expect(await getCompanyFeatures(db)).toMatchObject({
      customers: false,
      dealProfit: false,
      hours: false,
      invoicing: true,
      attendance: false,
      payables: false,
      expenseRequests: false,
      payroll: false,
    });
    const partner = await createPartner(db, { name: "架空取引先", kind: "customer" }, owner);
    const input = {
      partnerId: partner.id,
      title: "架空の品物",
      issueDate: "2026-12-01",
      pricesIncludeTax: false,
      lines: [
        { name: "食品", quantity: "1", unitPrice: "1000", taxCategoryCode: "sales_8r" },
        { name: "容器", quantity: "1", unitPrice: "1000", taxCategoryCode: "sales_10" },
      ],
    };
    const quote = await createInvoiceDraft(db, { ...input, docType: "quote" }, owner);
    await issueInvoice(db, quote.id, owner);
    const draft = await createInvoiceDraft(
      db,
      {
        ...input,
        docType: "invoice",
        sourceInvoiceId: quote.id,
        issueDate: "2026-12-02",
        dueDate: day,
      },
      owner,
    );
    const invoice = await issueInvoice(db, draft.id, owner);
    expect(invoice.total).toBe(2180n);
    const stored = await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(stored).toMatchObject({
      sourceInvoiceId: quote.id,
      taxByRate: { sales_8r: "80", sales_10: "100" },
    });
    expect(JSON.stringify(stored.issuerSnapshot)).toContain(registration);
    const paid = await recordInvoicePayment(
      db,
      invoice.id,
      {
        paidOn: day,
        walletId: wallet.id,
        amount: "2180",
        fee: "0",
        walletTransactionId: "",
      },
      owner,
    );
    expect(paid.status).toBe("paid");
    expect(
      await issueReceipt(
        db,
        invoice.id,
        { issueDate: day, proviso: "品物代" },
        { ...owner, today: day },
      ),
    ).toMatchObject({
      invoiceId: invoice.id,
      amount: 2180n,
      receivedOn: day,
    });
    await exportPending(db, "2180");

    // An allocated payment can still be present after a company replaces the full application.
    const another = await createInvoiceDraft(
      db,
      { ...input, docType: "invoice", dueDate: day },
      owner,
    );
    await issueInvoice(db, another.id, owner);
    const statementId = newId();
    const journalEntryId = await db.$transaction(async (tx) => {
      const amount = 2180n;
      await tx.walletTransaction.create({
        data: {
          id: statementId,
          walletId: wallet.id,
          txnDate: toDbDate(day),
          amount,
          descriptionRaw: "架空の入金",
          externalId: newId(),
        },
      });
      const current = await tx.invoice.findUniqueOrThrow({ where: { id: another.id } });
      const payment = await postInvoicePaymentInTransaction(
        tx,
        current,
        {
          paidOn: day,
          walletId: wallet.id,
          amount,
          fee: 0n,
          statementLineId: statementId,
        },
        owner,
      );
      await tx.walletTransaction.update({
        where: { id: statementId },
        data: {
          status: "registered",
          journalEntryId: payment.journalEntryId,
          settledAt: new Date(),
        },
      });
      await tx.depositAllocation.create({
        data: {
          statementId,
          journalEntryId: payment.journalEntryId,
          groupId: newId(),
          amount,
        },
      });
      return payment.journalEntryId;
    });
    const read = () => db.invoice.findUniqueOrThrow({ where: { id: another.id } });
    const before = await read();
    const paymentId = (before.payments as { id: string }[])[0]!.id;
    await expect(
      cancelInvoicePayment(db, another.id, { paymentId, reason: "訂正" }, owner),
    ).rejects.toThrow("明細と照合した入金です。帳簿を入にして取り消してください");
    expect(await read()).toEqual(before);
    expect(await db.journalEntry.count({ where: { reversalOfId: journalEntryId } })).toBe(0);
    expect(
      await db.depositAllocation.findUniqueOrThrow({ where: { journalEntryId } }),
    ).toMatchObject({ cancelledAt: null, statementId });
    expect(
      await db.walletTransaction.findUniqueOrThrow({ where: { id: statementId } }),
    ).toMatchObject({ status: "registered", journalEntryId });
  }),
);
