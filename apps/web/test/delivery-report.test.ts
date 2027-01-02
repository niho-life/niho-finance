import { expect, it } from "vitest";
import { readDeliveryReport } from "../../../ops/evidence-mail/delivery-report";

const id = "57cbdd86-5ae1-4d55-8d36-45d178b457af";
const failed = "Final-Recipient: rfc822; buyer@example.test\nAction: failed\nStatus: 5.1.1";
function report(mime: string, original: string, status = failed) {
  return Buffer.from(
    [
      "Content-Type: multipart/report; report-type=delivery-status;",
      ' boundary="notice"',
      "",
      "--notice",
      "Content-Type: text/plain",
      "",
      "X-Delivery-Id: ignored",
      "--notice",
      "Content-Type: message/delivery-status",
      "",
      "Reporting-MTA: dns; mx.example.test",
      "",
      status,
      "--notice",
      "Content-Type: " + mime,
      "",
      original,
      "--notice--",
      "",
    ].join("\r\n"),
  );
}

it("Gmail: reads the attached message and ignores its text", () => {
  const raw = report(
    "message/rfc822",
    "Received: a\nReceived: b\nX-Delivery-Id: " + id + "\n\nMessage-ID: ignored",
  );
  expect(readDeliveryReport(raw)).toEqual({
    deliveryId: id,
    messageId: null,
    recipients: [{ address: "buyer@example.test", action: "failed", status: "5.1.1" }],
  });
});

it("Postfix: recognizes a folded header and a delayed recipient", () => {
  const raw = report(
    "text/rfc822-headers",
    "MESSAGE-ID:\n <a@example.test>",
    "Final-Recipient: RFC822;\n buyer@example.test\nAction: delayed\nStatus: 4.2.0",
  );
  expect(readDeliveryReport(raw)).toEqual({
    deliveryId: null,
    messageId: "a@example.test",
    recipients: [{ address: "buyer@example.test", action: "delayed", status: "4.2.0" }],
  });
});

it("Exchange: keeps each recipient's own status", () => {
  const raw = report(
    "message/rfc822",
    "x-delivery-id:\n " + id,
    "FINAL-RECIPIENT: rfc822; copy@example.test\nACTION: DELIVERED\nSTATUS: 2.0.0\n\n" + failed,
  );
  expect(readDeliveryReport(raw)?.recipients).toEqual([
    { address: "copy@example.test", action: "delivered", status: "2.0.0" },
    { address: "buyer@example.test", action: "failed", status: "5.1.1" },
  ]);
});

it("discards damaged reports and ambiguous identifiers", () => {
  for (const raw of [
    Buffer.from("broken"),
    report("message/rfc822", "Subject: test"),
    report("message/rfc822", "X-Delivery-Id: a\nX-Delivery-Id: b"),
    report("message/rfc822", "X-Delivery-Id: " + id).subarray(0, 100),
  ])
    expect(readDeliveryReport(raw)).toBeNull();
});
