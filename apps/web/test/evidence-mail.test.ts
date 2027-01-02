import PostalMime from "postal-mime";
import { describe, expect, it } from "vitest";
import {
  authenticatedFrom,
  classifyEnvelope,
  isPaymentMail,
  isPaymentSubject,
} from "../../../ops/evidence-mail/policy.ts";

const config = {
  forwardAddress: "forward-private@example.com",
  forwarder: "accounting@example.org",
  manualAddress: "receipts@example.com",
  manualSenders: ["accounting@example.org"],
};

it.each(["入出金明細", "口座明細", "振込入金明細"])("accepts %s on a text attachment", (word) => {
  // A notice without the file carries nothing to keep.
  expect(isPaymentMail({ subject: word + "の公開予定", text: "来月から公開します" })).toBe(false);
  expect(isPaymentMail({ subject: "ご連絡", attachments: [{ filename: word + ".txt" }] })).toBe(
    true,
  );
  const mail = { subject: "ご連絡", text: word };
  expect(isPaymentMail({ ...mail, attachments: [{ mimeType: "text/plain" }] })).toBe(true);
  expect(
    isPaymentMail({ ...mail, attachments: [{ mimeType: "text/plain", disposition: "inline" }] }),
  ).toBe(false);
});

it("trusts the receiving MX's first result, requiring a single aligned DMARC pass", async () => {
  const mail = await PostalMime.parse(
    "Authentication-Results: mx.cloudflare.net; dmarc=fail\r\n" +
      "Authentication-Results: mx.cloudflare.net; dmarc=pass\r\n" +
      "From: seller@example.net\r\nSubject: Receipt\r\n\r\nbody",
  );
  expect(authenticatedFrom(mail.headers)).toBe(false);
  expect(
    authenticatedFrom([
      {
        key: "authentication-results",
        value: "mx.cloudflare.net; dkim=pass; dmarc=pass header.from=example.net",
      },
    ]),
  ).toBe(true);
  expect(
    authenticatedFrom([{ key: "authentication-results", value: "example.net; dmarc=pass" }]),
  ).toBe(false);
});

describe("payment mail", () => {
  it.each([
    "適格請求書のご案内",
    "お支払い完了のお知らせ",
    "お支払いが完了しました",
    "お支払いありがとうございます",
    "お支払いを受け付けました",
    "ご請求額のお知らせ",
    "ご請求金額確定のご案内",
    "ご利用明細",
    "ご購入明細のお知らせ",
    "電子レシートをお送りします",
    "【領収書】ご注文の確認",
    "請求書送付のご案内（お支払いのお願い）",
    "返金のお知らせ",
    "返金手続きが完了しました",
    "請求金額のお知らせ: KK0000000",
    "プラン変更の差額 ¥1,200の支払いが完了しました",
    "Your receipt from Kakuu Cloud",
    "Kakuu Cloud: your invoice is available",
    "Your receipts for October",
    "Your payment was successful",
    "Thank you for your payment",
    "Order acknowledgment",
    "Your billing statement is ready",
    "Your API account has been funded",
  ])("accepts the subject %s", (subject) => {
    expect(isPaymentSubject(subject)).toBe(true);
  });

  it.each([
    "お支払い方法を更新してください",
    "お支払いに失敗しました",
    "お支払いのお願い",
    "商品発送のお知らせ（領収書について）",
    "秋のキャンペーン",
    "Your payment failed",
    "Update your payment method",
    "Your parcel has shipped",
    "打ち合わせの日程",
    "You need to verify your identity",
    "100% of budget reached",
    "【架空ペイ】ご利用開始のお知らせ",
    "口座から自動で｜口座振替スタートガイド",
  ])("does not take the subject %s alone", (subject) => {
    expect(isPaymentSubject(subject)).toBe(false);
  });

  it("takes a file with a payment word in the subject, the body or the file name", () => {
    const pdf = { filename: "scan.pdf", mimeType: "application/pdf", disposition: "attachment" };
    expect(isPaymentMail({ subject: "10月分", attachments: [pdf] })).toBe(false);
    expect(
      isPaymentMail({ subject: "10月分", text: "請求書をお送りします", attachments: [pdf] }),
    ).toBe(true);
    expect(
      isPaymentMail({ subject: "10月分", attachments: [{ ...pdf, filename: "invoice_10.pdf" }] }),
    ).toBe(true);
    expect(
      isPaymentMail({ subject: "発送のお知らせ", html: "<p>領収書を同封</p>", attachments: [pdf] }),
    ).toBe(true);
    const logo = { filename: "logo.png", mimeType: "image/png", disposition: "inline" };
    expect(isPaymentMail({ subject: "ご連絡", text: "請求書の件です", attachments: [logo] })).toBe(
      false,
    );
  });

  it("takes a body without a file only when an amount stands beside the payment word", () => {
    const html = "<table><tr><td>領収書</td><td>&#165;1,200</td></tr></table>";
    expect(isPaymentMail({ subject: "架空クラウドからのお知らせ", html })).toBe(true);
    expect(isPaymentMail({ subject: "ご連絡", text: "請求書の件でご相談です" })).toBe(false);
    expect(isPaymentMail({ subject: "ご連絡", text: "参加費は 1,200円です" })).toBe(false);
    expect(isPaymentMail({ subject: "お支払い方法を更新してください", html })).toBe(false);
  });

  it("takes an order or a purchase whose subject names no payment", () => {
    const purchase = "You've made a purchase from Kakuu.\nRegistration fee 1 $11.00\nTotal$11.00";
    expect(isPaymentMail({ subject: "Kakuu: Thank you", text: purchase })).toBe(true);
    const order = "ご注文番号：K0000000\n年間のメンバーシップ\n12,000円\nご注文合計 12,000円";
    expect(isPaymentMail({ subject: "ご注文ありがとうございますK0000000", text: order })).toBe(
      true,
    );
    expect(isPaymentMail({ subject: "Kakuu: Thank you", text: "Thank you for joining" })).toBe(
      false,
    );
    const receipt = { filename: "0000_領収書.pdf", mimeType: "application/pdf" };
    expect(
      isPaymentMail({
        subject: "Re: 【要確認】 No.0000",
        text: "商品を発送しました",
        attachments: [receipt],
      }),
    ).toBe(true);
  });
});

it("admits only authenticated delivery reports from the registered forwarder", () => {
  const report = {
    recipient: config.forwardAddress,
    authenticated: true,
    via: "accounting+caf_=private@example.org",
    from: "mailer-daemon@example.org",
    subject: "Delivery Status Notification",
    contentType: 'multipart/report; boundary="test"; REPORT-TYPE="delivery-status"',
  };
  expect(classifyEnvelope(report, config)).toEqual({ kind: "delivery" });
  expect(classifyEnvelope({ ...report, from: "postmaster@example.com" }, config)).toEqual({
    kind: "delivery",
  });
  for (const override of [
    { via: "unknown@example.org" },
    { authenticated: false },
    { from: "other@example.com" },
    { recipient: config.manualAddress },
    { contentType: "multipart/report; report-type=feedback-report" },
  ])
    expect(classifyEnvelope({ ...report, ...override }, config).kind).toBeNull();
});

it("accepts the timestamp service's certificates, which carry no payment words", () => {
  const certificate = {
    recipient: config.forwardAddress,
    from: "stamp@tsa.example.com",
    authenticated: true,
    via: "accounting+caf_=private@example.org",
    subject: "certificate",
  };
  expect(classifyEnvelope(certificate, config)).toEqual({ kind: null, reason: "not_payment" });
  const on = { ...config, timestampSender: certificate.from };
  expect(classifyEnvelope(certificate, on)).toEqual({ kind: "automatic" });
  for (const [envelope, reason] of [
    [{ ...certificate, authenticated: false }, "authentication_failed"],
    [{ ...certificate, via: "someone@example.net" }, "forwarder_mismatch"],
  ] as const) {
    expect(classifyEnvelope(envelope, on)).toEqual({ kind: null, reason });
  }
});

it("routes a mail by its address and says why it was not accepted", () => {
  const automatic = {
    recipient: config.forwardAddress,
    from: "seller@example.net",
    authenticated: true,
    via: "accounting+caf_=private@example.org",
    subject: "支払明細書",
  };
  const manual = {
    ...automatic,
    recipient: config.manualAddress,
    from: config.manualSenders[0]!,
    subject: "メモ",
  };
  expect(classifyEnvelope(automatic, config)).toEqual({ kind: "automatic" });
  expect(classifyEnvelope(manual, config)).toEqual({ kind: "manual" });
  expect(
    classifyEnvelope(
      { ...automatic, from: "forwarding-noreply@google.com", subject: "Forwarding confirmation" },
      config,
    ),
  ).toEqual({ kind: "verification" });
  for (const [envelope, reason] of [
    [{ ...automatic, from: undefined }, "sender_missing"],
    [{ ...automatic, authenticated: false }, "authentication_failed"],
    [{ ...automatic, recipient: "other@example.com" }, "unknown_address"],
    [{ ...manual, from: "seller@example.net" }, "manual_sender_not_registered"],
    [{ ...automatic, via: "other@example.net" }, "forwarder_mismatch"],
    [{ ...automatic, from: "info@example.org" }, "own_domain"],
    [{ ...automatic, from: "no-reply@mail.example.org" }, "own_domain"],
    [{ ...automatic, subject: "打ち合わせの日程" }, "not_payment"],
  ] as const) {
    expect(classifyEnvelope(envelope, config)).toEqual({ kind: null, reason });
  }
});
