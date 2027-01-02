import { expect, it } from "vitest";
import { invoicePageContent } from "../src/invoice-pages";

it("publishes only the allowed invoice fields, even when the source contains other data", () => {
  const source = {
    docType: "invoice",
    status: "issued",
    number: "INV-1",
    title: "保守",
    issueDate: "2027-01-01",
    dueDate: "2027-01-31",
    paidOn: null,
    total: 12000n,
    balance: 12000n,
    issuer: {
      name: "架空発行元",
      address: "架空県",
      buildingName: "架空ビル",
      contactName: "非公開",
      bankAccount: {
        bankName: "架空銀行",
        branchName: "本店",
        accountType: "ordinary",
        accountNumber: "0000000",
        accountHolder: "カクウ",
        note: "",
      },
    },
    recipient: {
      name: "架空商店",
      contactName: "非公開",
      honorific: "company",
      email: "fictional@example.invalid",
      partnerId: "非公開",
    },
    internalMemo: "非公開",
    journalEntry: { id: "非公開" },
    paymentMethods: ["card"],
    cardPaymentActive: true,
    cardPaymentUrl: "https://payment.example.invalid",
  } as const;
  const invoice = { ...source, paymentMethods: [...source.paymentMethods] };
  expect(invoicePageContent(invoice, false)).toStrictEqual({
    status: "unpaid",
    number: "INV-1",
    title: "保守",
    issuer: "架空発行元",
    address: "架空県 架空ビル",
    logo: null,
    recipient: "架空商店 御中",
    issueDate: "2027-01-01",
    dueDate: "2027-01-31",
    paidOn: null,
    total: "12000",
    balance: "12000",
    bank: null,
    cardUrl: source.cardPaymentUrl,
    hasReceipt: false,
  });
  expect(invoicePageContent({ ...invoice, balance: 1000n }, false)).toMatchObject({
    status: "partial",
    cardUrl: null,
  });
  // 前受金 taken off when it was issued: the rest is still unpaid, and the card page is open.
  const advances = [{ invoiceId: "a", number: "INV-0", name: "着手金", amount: "5000" }];
  expect(invoicePageContent({ ...invoice, advances, balance: 7000n }, false)).toMatchObject({
    status: "unpaid",
    balance: "7000",
    cardUrl: source.cardPaymentUrl,
  });
  expect(invoicePageContent({ ...invoice, advances, balance: 6000n }, false).status).toBe(
    "partial",
  );
  expect(invoicePageContent({ ...invoice, cardPaymentActive: false }, false).cardUrl).toBeNull();
  expect(invoicePageContent({ ...invoice, paymentMethods: ["bank_transfer"] }, false).bank).toBe(
    "架空銀行 本店 普通 0000000\n口座名義 カクウ",
  );
});
