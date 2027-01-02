import { invoiceMailSchema, type InvoiceDetail } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import type { ZodError } from "zod";
import {
  buildInvoiceMailDraft,
  buildInvoiceReminderDraft,
  type InvoiceMailSource,
} from "../app/(app)/invoices/_lib/mail-draft";

/** A fictional issued invoice (18 §11): the totals of the fixture, a 振込先, a partner with mail. */
function source(overrides: Partial<InvoiceMailSource> = {}): InvoiceMailSource {
  const issuer: InvoiceDetail["issuer"] = {
    name: "架空商会株式会社",
    address: null,
    buildingName: null,
    representative: null,
    contactName: null,
    invoiceRegistrationNumber: null,
    invoiceRegisteredOn: null,
    qualified: false,
    bankAccount: {
      bankName: "架空銀行",
      branchName: "見本支店",
      accountType: "ordinary",
      accountNumber: "0000000",
      accountHolder: "カ）カクウショウカイ",
      note: null,
    },
  };
  return {
    docType: "invoice",
    number: "INV-2026-0001",
    dueDate: "2027-01-31",
    total: 138_622n,
    issuer,
    recipient: {
      partnerId: "p",
      name: "架空デザイン合同会社",
      address: null,
      contactName: "架空担当",
      honorific: "company",
      email: "billing@example.com",
      partnerIsActive: true,
    },
    sentTo: null,
    ...overrides,
  };
}

describe("the default mail of a document", () => {
  it("keeps the exact default letters when the page is off, stopped or expired", () => {
    const invoice = source({ invoicePage: null });
    const reminder = { ...invoice, balance: 138622n };
    const sending = `架空デザイン合同会社 ご担当者様

いつもお世話になっております。架空商会株式会社です。
請求書（INV-2026-0001）をお送りします。添付の PDF をご確認ください。

ご請求金額：¥ 138,622（税込）
支払期限：2027年1月31日
お振込先：架空銀行 見本支店 普通 0000000
口座名義：カ）カクウショウカイ

ご不明な点がありましたら、このメールにご返信ください。
よろしくお願いいたします。

架空商会株式会社
`;
    const reminding = `架空デザイン合同会社 ご担当者様

いつもお世話になっております。架空商会株式会社です。
請求書（INV-2026-0001）のお支払いについてご連絡いたしました。
お支払期限：2027年1月31日
未入金額：¥ 138,622
お振込先：架空銀行 見本支店 普通 0000000
口座名義：カ）カクウショウカイ

お手数ですが、お支払いの状況をご確認いただけますでしょうか。
行き違いでお支払い済みの場合はご容赦ください。
よろしくお願いいたします。

架空商会株式会社
`;
    for (const invoicePage of [null, { created: true, stopped: true, lastOpenedAt: null }]) {
      expect(buildInvoiceMailDraft({ ...invoice, invoicePage }).text).toBe(sending);
      expect(buildInvoiceReminderDraft({ ...reminder, invoicePage }).text).toBe(reminding);
    }
    const invoicePage = { created: false, stopped: false, lastOpenedAt: null };
    const line = "お支払いの状況と領収書：{{受取ページのURL}}";
    expect(buildInvoiceMailDraft({ ...invoice, invoicePage }).text).toBe(
      sending.replace("カ）カクウショウカイ", "カ）カクウショウカイ\n" + line),
    );
    expect(buildInvoiceReminderDraft({ ...reminder, invoicePage }).text).toBe(
      reminding.replace("カ）カクウショウカイ", "カ）カクウショウカイ\n" + line),
    );
    expect(
      buildInvoiceMailDraft({ ...invoice, invoicePage }, { subject: null, text: "独自の本文" })
        .text,
    ).toBe("独自の本文");
    expect(buildInvoiceMailDraft({ ...invoice, invoicePage, docType: "quote" }).text).not.toContain(
      line,
    );
  });

  it("keeps legacy bank instructions and orders the chosen methods", () => {
    expect(buildInvoiceMailDraft(source({ paymentMethods: [] }))).toEqual(
      buildInvoiceMailDraft(source()),
    );
    const text = buildInvoiceMailDraft(
      source({ paymentMethods: ["direct_debit", "card", "bank_transfer"] }),
    ).text;
    expect(text).toContain("{{カード決済のURL}}");
    expect(text.indexOf("お振込先")).toBeLessThan(text.indexOf("カードでのお支払い"));
    expect(text.indexOf("カードでのお支払い")).toBeLessThan(text.indexOf("口座振替"));
    expect(buildInvoiceMailDraft(source({ paymentMethods: ["card"] })).text).not.toContain(
      "お振込先",
    );
    const skipped = buildInvoiceMailDraft(
      source({ paymentMethods: [], cardPaymentSkipped: true }),
    ).text;
    expect(skipped).toContain("お振込先");
    expect(skipped).not.toContain("カードでのお支払い");
  });
  it("includes the same payment instructions after the remaining amount, limiting card to the full balance", () => {
    const invoice = source({
      paymentMethods: ["card", "direct_debit", "bank_transfer"],
      cardPaymentUrl: "https://pay.example.invalid/link",
      cardPaymentActive: true,
    });
    const reminder = (balance: bigint, cardPaymentActive = true) =>
      buildInvoiceReminderDraft({ ...invoice, balance, cardPaymentActive }).text;
    const full = reminder(invoice.total);
    expect(full).toContain("未入金額：¥ 138,622\nお振込先");
    expect(full.indexOf("お振込先")).toBeLessThan(full.indexOf("カードでのお支払い"));
    expect(full.indexOf("カードでのお支払い")).toBeLessThan(full.indexOf("口座振替"));
    expect(full).toContain(invoice.cardPaymentUrl);
    for (const text of [reminder(1n), reminder(invoice.total, false)]) {
      expect(text).toContain("お振込先");
      expect(text).toContain("口座振替");
      expect(text).not.toContain("カードでのお支払い");
      expect(text).not.toContain(invoice.cardPaymentUrl);
    }
  });
  it("uses the issued URL in the send review and the token before issue", () => {
    const card = source({ paymentMethods: ["card"] });
    expect(buildInvoiceMailDraft(card).text).toContain("{{カード決済のURL}}");
    const url = "https://pay.example.invalid/link";
    expect(buildInvoiceMailDraft({ ...card, cardPaymentUrl: url }).text).toContain(url);
  });

  it("prefers the invoice address, then the previous destination and finally the partner history", () => {
    const invoice = source({
      sentTo: "previous@example.com",
      lastPartnerSentTo: "other@example.com",
    });
    expect(buildInvoiceMailDraft(invoice).to).toBe("billing@example.com");
    invoice.recipient.email = null;
    expect(buildInvoiceMailDraft(invoice).to).toBe("previous@example.com");
    invoice.sentTo = null;
    expect(buildInvoiceMailDraft(invoice).to).toBe("other@example.com");
  });
  it("writes a business letter with the amount, the due date and the 振込先", () => {
    const draft = buildInvoiceMailDraft(source());
    expect(draft.to).toBe("billing@example.com");
    expect(draft.subject).toBe("請求書（INV-2026-0001）のご送付｜架空商会株式会社");
    expect(draft.text.split("\n")).toEqual(
      expect.arrayContaining([
        "架空デザイン合同会社 ご担当者様",
        "いつもお世話になっております。架空商会株式会社です。",
        "請求書（INV-2026-0001）をお送りします。添付の PDF をご確認ください。",
        "ご請求金額：¥ 138,622（税込）",
        "支払期限：2027年1月31日",
        "お振込先：架空銀行 見本支店 普通 0000000",
        "口座名義：カ）カクウショウカイ",
      ]),
    );
    expect(draft.text.trimEnd().endsWith("架空商会株式会社")).toBe(true);
  });

  it("leaves the 振込先 out of a quote and names its own amount and due date", () => {
    const draft = buildInvoiceMailDraft(
      source({ docType: "quote", number: "QT-2026-0002", dueDate: "2026-12-31" }),
    );
    expect(draft.subject).toBe("見積書（QT-2026-0002）のご送付｜架空商会株式会社");
    expect(draft.text).toContain("お見積金額：¥ 138,622（税込）");
    expect(draft.text).toContain("有効期限：2026年12月31日");
    expect(draft.text).not.toContain("お振込先");
  });

  it("expands each configured placeholder and offers the partner's CC", () => {
    const invoice = source({ title: "架空サイトの保守" });
    invoice.recipient.cc = ["copy@example.com"];
    expect(
      buildInvoiceMailDraft(invoice, {
        subject: "{{書類番号}} {{件名}}",
        text: "{{取引先名}} {{担当者名}} {{金額}} {{期日}}",
      }),
    ).toEqual({
      to: "billing@example.com",
      cc: "copy@example.com",
      subject: "INV-2026-0001 架空サイトの保守",
      text: "架空デザイン合同会社 架空担当 138,622 円 2027年1月31日",
    });
    expect(
      invoiceMailSchema.parse({
        to: "billing@example.com",
        cc: "a@example.com,a@example.com",
        subject: "書類",
        text: "見本",
      }).cc,
    ).toEqual(["a@example.com"]);
  });

  it("falls back to the last mail destination, never to a recorded method", () => {
    const noMail = { ...source().recipient, email: null };
    expect(
      buildInvoiceMailDraft(source({ recipient: noMail, sentTo: "a@example.com, b@example.com" }))
        .to,
    ).toBe("a@example.com, b@example.com");
    expect(buildInvoiceMailDraft(source({ recipient: noMail, sentTo: "郵送" })).to).toBe("");
  });
});

describe("the mail form", () => {
  it("takes up to 5 addresses separated by commas or spaces, without duplicates", () => {
    const parsed = invoiceMailSchema.parse({
      to: "a@example.com, b@example.com  a@example.com",
      subject: "件名",
      text: "本文",
    });
    expect(parsed.to).toEqual(["a@example.com", "b@example.com"]);
  });

  it("names what is wrong with the recipients", () => {
    const messageOf = (to: string) => {
      try {
        invoiceMailSchema.parse({ to, subject: "件名", text: "本文" });
      } catch (error) {
        return (error as ZodError).issues[0]?.message;
      }
      return null;
    };
    expect(messageOf("")).toBe("宛先のメールアドレスを入れてください");
    expect(messageOf("billing@example")).toContain("メールアドレスの形ではありません");
    expect(
      messageOf(
        "1@example.com 2@example.com 3@example.com 4@example.com 5@example.com 6@example.com",
      ),
    ).toBe("宛先は 5 件までにしてください");
  });
});
