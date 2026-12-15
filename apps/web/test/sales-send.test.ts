import type * as InvoiceDb from "@niho-finance/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliverReviewedInvoiceMail,
  type InvoiceMailReview,
} from "../app/(app)/invoices/_lib/mail";

const fakes = vi.hoisted(() => ({
  getInvoiceDetail: vi.fn(),
  reserveInvoiceMail: vi.fn(),
  finishInvoiceMail: vi.fn(),
  matchDocumentMailAttachments: vi.fn(),
  invoicePdfBytes: vi.fn(),
  sendMail: vi.fn(),
}));

vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof InvoiceDb>()),
  getInvoiceDetail: fakes.getInvoiceDetail,
  reserveInvoiceMail: fakes.reserveInvoiceMail,
  finishInvoiceMail: fakes.finishInvoiceMail,
  matchDocumentMailAttachments: fakes.matchDocumentMailAttachments,
}));
vi.mock("../app/(app)/invoices/_lib/issued-pdf", () => ({
  invoicePdfBytes: fakes.invoicePdfBytes,
}));
vi.mock("../lib/mail", () => ({ sendMail: fakes.sendMail }));
vi.mock("../lib/pdf/invoice", () => ({
  invoicePdfFileNames: () => ({ utf8FileName: "発行した請求書.pdf" }),
}));

const db = {} as InvoiceDb.Db;
const review: InvoiceMailReview = {
  key: "57cbdd86-5ae1-4d55-8d36-45d178b457af",
  pdfDocumentId: "issued-pdf",
  review: { mode: "unsent" },
};
const mail = { to: ["customer@example.com"], subject: "確認済みの件名", text: "確認済みの本文" };
const actor = { actor: "tester@example.com" };
const send = (id = "invoice-a") => deliverReviewedInvoiceMail(db, id, review, mail, actor);

beforeEach(() => {
  vi.resetAllMocks();
  fakes.getInvoiceDetail.mockResolvedValue({
    pdfDocumentId: "issued-pdf",
  } satisfies Partial<InvoiceDb.InvoiceDetail>);
  fakes.reserveInvoiceMail.mockResolvedValue("reserved");
  fakes.matchDocumentMailAttachments.mockResolvedValue([]);
  fakes.finishInvoiceMail.mockResolvedValue("recorded");
  fakes.invoicePdfBytes.mockResolvedValue(Uint8Array.of(1, 2, 3));
  fakes.sendMail.mockResolvedValue({ ok: true, transport: "smtp", messageId: "fake" });
});

describe("売上の書類ごとの送付", () => {
  it("reserves before SMTP and uses the reviewed message and issued PDF", async () => {
    expect(await send()).toEqual({ status: "sent" });
    expect(fakes.reserveInvoiceMail).toHaveBeenCalledWith(
      db,
      "invoice-a",
      { ...review, attachmentIds: [], scheduleId: undefined },
      actor,
    );
    expect(fakes.sendMail).toHaveBeenCalledWith({
      ...mail,
      trackDelivery: true,
      prefixSubject: false,
      attachments: [
        {
          filename: "発行した請求書.pdf",
          content: Buffer.from([1, 2, 3]),
          contentType: "application/pdf",
        },
      ],
    });
    expect(fakes.reserveInvoiceMail.mock.invocationCallOrder[0]).toBeLessThan(
      fakes.sendMail.mock.invocationCallOrder[0]!,
    );
    expect(fakes.finishInvoiceMail).toHaveBeenCalledWith(
      db,
      "invoice-a",
      review.key,
      {
        status: "succeeded",
        sentTo: mail.to[0],
        subject: mail.subject,
        cc: undefined,
        attachments: [],
      },
      actor,
    );
  });

  it.each(["already_sent", "processing", "uncertain", "unavailable"])(
    "does not call SMTP for %s",
    async (status) => {
      fakes.reserveInvoiceMail.mockResolvedValueOnce(status);
      expect(await send()).toEqual({ status });
      expect(fakes.sendMail).not.toHaveBeenCalled();
    },
  );

  it("asks for a new review when the stored PDF reference has changed", async () => {
    fakes.getInvoiceDetail.mockResolvedValueOnce({ pdfDocumentId: "different-pdf" });
    expect(await send()).toEqual({ status: "unavailable" });
    expect(fakes.reserveInvoiceMail).not.toHaveBeenCalled();
    expect(fakes.sendMail).not.toHaveBeenCalled();
  });

  it("allows only the refused document to retry and leaves the other result intact", async () => {
    fakes.sendMail.mockResolvedValueOnce({
      ok: false,
      error: "raw server diagnostic",
      deliveryFailure: "smtp_rejected",
    });
    expect(await send()).toMatchObject({ status: "retryable" });
    expect(await send("invoice-b")).toEqual({ status: "sent" });
    expect(fakes.finishInvoiceMail).toHaveBeenNthCalledWith(
      1,
      db,
      "invoice-a",
      review.key,
      {
        status: "failed",
        error: "smtp_rejected",
      },
      actor,
    );
    expect(fakes.finishInvoiceMail).toHaveBeenNthCalledWith(
      2,
      db,
      "invoice-b",
      review.key,
      {
        status: "succeeded",
        sentTo: mail.to[0],
        subject: mail.subject,
        cc: undefined,
        attachments: [],
      },
      actor,
    );
  });

  it("keeps unknown SMTP and post-SMTP database errors out of the retry path", async () => {
    fakes.sendMail.mockResolvedValueOnce({
      ok: false,
      error: "raw server diagnostic",
      deliveryFailure: "smtp_unknown",
    });
    fakes.finishInvoiceMail
      .mockResolvedValueOnce("recorded")
      .mockRejectedValueOnce(new Error("raw database diagnostic"));
    expect(await send()).toEqual({ status: "uncertain" });
    expect(await send("invoice-b")).toEqual({ status: "uncertain" });
    expect(fakes.finishInvoiceMail).toHaveBeenNthCalledWith(
      1,
      db,
      "invoice-a",
      review.key,
      { status: "uncertain", error: "smtp_unknown" },
      actor,
    );
    expect(fakes.finishInvoiceMail).toHaveBeenNthCalledWith(
      3,
      db,
      "invoice-b",
      review.key,
      { status: "uncertain", error: "record_failed" },
      actor,
    );
  });

  it("records a PDF failure as pre-send and a log delivery as test-only", async () => {
    fakes.invoicePdfBytes.mockRejectedValueOnce(new Error("storage details"));
    expect(await send()).toMatchObject({ status: "retryable" });
    expect(fakes.sendMail).not.toHaveBeenCalled();
    fakes.sendMail.mockResolvedValueOnce({ ok: true, transport: "log", messageId: null });
    expect(await send("invoice-b")).toEqual({ status: "logged" });
    expect(fakes.finishInvoiceMail).toHaveBeenLastCalledWith(
      db,
      "invoice-b",
      review.key,
      { status: "failed", error: "test_transport" },
      actor,
    );
  });
});
