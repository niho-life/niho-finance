import PostalMime from "postal-mime";
import { expect, it } from "vitest";
import {
  authenticatedFrom,
  classifyEnvelope,
  isPaymentSubject,
} from "../../../ops/evidence-mail/policy.ts";

const config = {
  forwardAddress: "forward-private@example.com",
  forwarder: "accounting@example.org",
  manualAddress: "receipts@example.com",
  manualSenders: ["accounting@example.org"],
};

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

it("accepts only payment subjects on the automatic route and restricts manual forwarding", () => {
  expect(isPaymentSubject("適格請求書のご案内")).toBe(true);
  expect(isPaymentSubject("お支払い完了のお知らせ")).toBe(true);
  expect(isPaymentSubject("お支払い方法を更新してください")).toBe(false);
  expect(isPaymentSubject("商品発送のお知らせ（領収書について）")).toBe(false);
  const automatic = {
    recipient: config.forwardAddress,
    from: "seller@example.net",
    authenticated: true,
    via: "accounting+caf_=private@example.org",
    subject: "支払明細書",
  };
  expect(classifyEnvelope(automatic, config)).toBe("automatic");
  expect(classifyEnvelope({ ...automatic, via: "other@example.net" }, config)).toBeNull();
  expect(classifyEnvelope({ ...automatic, authenticated: false }, config)).toBeNull();
  expect(classifyEnvelope({ ...automatic, recipient: config.manualAddress }, config)).toBeNull();
  expect(
    classifyEnvelope(
      { ...automatic, recipient: config.manualAddress, from: config.manualSenders[0]! },
      config,
    ),
  ).toBe("manual");
  expect(
    classifyEnvelope(
      { ...automatic, from: "forwarding-noreply@google.com", subject: "Forwarding confirmation" },
      config,
    ),
  ).toBe("verification");
});
