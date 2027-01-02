import { readFile } from "../app/(app)/invoices/_lib/evidence";
import type * as InvoiceDb from "@niho-finance/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliverReviewedInvoiceMail,
  type InvoiceMailReview,
} from "../app/(app)/invoices/_lib/mail";

const fakes = vi.hoisted(() => ({
  ensureInvoiceCardLink: vi.fn(),
  ensureInvoicePageUrl: vi.fn(),
  saveIssuedPdf: vi.fn(),
  renderInvoicePdf: vi.fn(),
  getInvoiceDetail: vi.fn(),
  reserveInvoiceMail: vi.fn(),
  finishInvoiceMail: vi.fn(),
  matchDocumentMailAttachments: vi.fn(),
  invoicePdfBytes: vi.fn(),
  sendMail: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  source: vi.fn(() => ({ mode: "smtp" })),
  startCustomerDelivery: vi.fn(),
  finishCustomerDelivery: vi.fn(),
  customerReplyTo: vi.fn(),
}));

vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof InvoiceDb>()),
  getInvoiceDetail: fakes.getInvoiceDetail,
  startCustomerDelivery: fakes.startCustomerDelivery,
  finishCustomerDelivery: fakes.finishCustomerDelivery,
  customerReplyTo: fakes.customerReplyTo,
  ensureInvoiceCardLink: fakes.ensureInvoiceCardLink,
  ensureInvoicePageUrl: fakes.ensureInvoicePageUrl,
  saveIssuedPdf: fakes.saveIssuedPdf,
  reserveInvoiceMail: fakes.reserveInvoiceMail,
  finishInvoiceMail: fakes.finishInvoiceMail,
  matchDocumentMailAttachments: fakes.matchDocumentMailAttachments,
}));
vi.mock("@niho-finance/storage/save", () => ({ prepareDocument: vi.fn() }));
vi.mock("../app/(app)/invoices/_lib/issued-pdf", () => ({
  invoicePdfBytes: fakes.invoicePdfBytes,
}));
vi.mock("../lib/env", () => ({ appEnv: () => ({ NIHO_FINANCE_MAIL: "smtp" }) }));
vi.mock("../lib/mail/source", () => ({ mailSource: () => Promise.resolve(fakes.source()) }));
vi.mock("../lib/mail", () => ({
  sendMail: (message: unknown, _env: unknown, source: unknown) => fakes.sendMail(message, source),
}));
vi.mock("../lib/pdf/invoice", () => ({
  toInvoicePdfData: (detail: unknown) => detail,
  renderInvoicePdf: fakes.renderInvoicePdf,
  invoicePdfFileNames: () => ({ utf8FileName: "発行した請求書.pdf" }),
}));

const db = { $connect: vi.fn() } as unknown as InvoiceDb.Db;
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
  fakes.source.mockClear();
  fakes.startCustomerDelivery.mockResolvedValue(review.key);
  fakes.finishCustomerDelivery.mockResolvedValue(undefined);
  fakes.customerReplyTo.mockResolvedValue("reply@example.test");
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
  const pageMail = { ...mail, text: "お支払いの状況と領収書: {{受取ページのURL}}" };
  const pageDetail = {
    pdfDocumentId: "issued-pdf",
    invoicePage: { created: true, stopped: false, lastOpenedAt: null },
  };

  it("resolves the receiving page only at delivery and keeps the PDF", async () => {
    const url = "https://page.example.invalid/i/fictional";
    fakes.getInvoiceDetail.mockResolvedValue(pageDetail);
    fakes.ensureInvoicePageUrl.mockResolvedValue(url);
    expect(await deliverReviewedInvoiceMail(db, "invoice-a", review, pageMail, actor)).toEqual({
      status: "sent",
    });
    expect(fakes.ensureInvoicePageUrl).toHaveBeenCalledWith(db, "invoice-a", {
      ...actor,
      readFile,
    });
    expect(fakes.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "お支払いの状況と領収書: " + url,
        attachments: [expect.objectContaining({ contentType: "application/pdf" })],
      }),
      { mode: "smtp" },
    );
  });

  it("stops a stale or unavailable page before reservation and allows mail without the marker", async () => {
    fakes.ensureInvoicePageUrl.mockRejectedValue(new Error("unavailable"));
    for (const invoicePage of [
      null,
      { created: true, stopped: true, lastOpenedAt: null },
      pageDetail.invoicePage,
    ]) {
      fakes.getInvoiceDetail.mockResolvedValue({ ...pageDetail, invoicePage });
      expect(
        await deliverReviewedInvoiceMail(db, "invoice-a", review, pageMail, actor),
      ).toMatchObject({
        status: "retryable",
        pageFailure: true,
        message: invoicePage
          ? "受取ページの URL を作り直すか、本文の「{{受取ページのURL}}」を消してください"
          : "本文の「{{受取ページのURL}}」を消してください",
      });
    }
    expect(fakes.ensureInvoicePageUrl).toHaveBeenCalledTimes(1);
    expect(fakes.reserveInvoiceMail).not.toHaveBeenCalled();
    expect(fakes.sendMail).not.toHaveBeenCalled();
    expect(await send()).toEqual({ status: "sent" });
    expect(fakes.ensureInvoicePageUrl).toHaveBeenCalledTimes(1);
    expect(fakes.sendMail).toHaveBeenCalledWith(expect.objectContaining({ text: mail.text }), {
      mode: "smtp",
    });
  });

  it("stops before mail reservation and retries with the saved PDF and final URL", async () => {
    const detail = {
      paymentMethods: ["card"],
      pdfDocumentId: null,
      status: "issued",
      docType: "invoice",
      number: "INV-2027-0001",
      recipient: { name: "架空商会" },
    };
    const url = "https://pay.example.com/test";
    fakes.getInvoiceDetail
      .mockResolvedValueOnce(detail)
      .mockResolvedValueOnce(detail)
      .mockResolvedValueOnce({ ...detail, cardPaymentUrl: url })
      .mockResolvedValueOnce({ ...detail, cardPaymentUrl: url, pdfDocumentId: "issued-pdf" });
    fakes.ensureInvoiceCardLink.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fakes.saveIssuedPdf.mockResolvedValueOnce("issued-pdf");
    const deliver = () =>
      deliverReviewedInvoiceMail(
        db,
        "invoice-a",
        { ...review, pdfDocumentId: null },
        { ...mail, text: "{{カード決済のURL}}" },
        actor,
      );
    expect(await deliver()).toMatchObject({ status: "retryable" });
    expect(fakes.renderInvoicePdf).not.toHaveBeenCalled();
    expect(fakes.saveIssuedPdf).not.toHaveBeenCalled();
    expect(fakes.reserveInvoiceMail).not.toHaveBeenCalled();
    expect(fakes.sendMail).not.toHaveBeenCalled();
    expect(await deliver()).toEqual({ status: "sent" });
    expect(fakes.renderInvoicePdf).toHaveBeenCalledWith(
      expect.objectContaining({ cardPaymentUrl: url }),
    );
    expect(fakes.saveIssuedPdf.mock.invocationCallOrder[0]).toBeLessThan(
      fakes.sendMail.mock.invocationCallOrder[0]!,
    );
    expect(fakes.sendMail).toHaveBeenCalledWith(expect.objectContaining({ text: url }), {
      mode: "smtp",
    });
  });

  it("omits an empty reply address and stops before SMTP in a transaction", async () => {
    fakes.customerReplyTo.mockResolvedValueOnce(null);
    expect(await send()).toEqual({ status: "sent" });
    expect(fakes.sendMail.mock.calls[0]?.[0]).not.toHaveProperty("replyTo");
    fakes.sendMail.mockClear();
    const tx = { $transaction: vi.fn() } as unknown as InvoiceDb.Db;
    expect(await deliverReviewedInvoiceMail(tx, "invoice-a", review, mail, actor)).toMatchObject({
      status: "retryable",
    });
    expect(fakes.sendMail).not.toHaveBeenCalled();
  });

  it("keeps SMTP success when the delivery record fails", async () => {
    fakes.finishCustomerDelivery.mockRejectedValueOnce(new Error("record error"));
    expect(await send()).toEqual({ status: "sent" });
    expect(fakes.finishInvoiceMail).toHaveBeenCalledTimes(1);
  });

  it("uses a single source when the sender changes after reservation", async () => {
    fakes.source.mockReturnValueOnce({ mode: "smtp" });
    fakes.startCustomerDelivery.mockImplementationOnce(() => {
      fakes.source.mockReturnValueOnce({ mode: "log" });
      return Promise.resolve(review.key);
    });
    expect(await send()).toEqual({ status: "sent" });
    expect(fakes.source).toHaveBeenCalledTimes(1);
    expect(fakes.sendMail).toHaveBeenCalledTimes(1);
    expect(fakes.sendMail.mock.calls[0]?.[1]).toEqual({ mode: "smtp" });
    fakes.source.mockReset();
  });

  it("reserves before SMTP and uses the reviewed message and issued PDF", async () => {
    expect(await send()).toEqual({ status: "sent" });
    expect(fakes.reserveInvoiceMail).toHaveBeenCalledWith(
      db,
      "invoice-a",
      { ...review, attachmentIds: [], scheduleId: undefined },
      actor,
    );
    expect(fakes.sendMail).toHaveBeenCalledWith(
      {
        ...mail,
        purpose: "customer",
        trackDelivery: true,
        prefixSubject: false,
        replyTo: "reply@example.test",
        headers: { "X-Delivery-Id": review.key },
        attachments: [
          {
            filename: "発行した請求書.pdf",
            content: Buffer.from([1, 2, 3]),
            contentType: "application/pdf",
          },
        ],
      },
      { mode: "smtp" },
    );
    expect(fakes.reserveInvoiceMail.mock.invocationCallOrder[0]).toBeLessThan(
      fakes.sendMail.mock.invocationCallOrder[0]!,
    );
    expect(fakes.startCustomerDelivery.mock.invocationCallOrder[0]).toBeLessThan(
      fakes.sendMail.mock.invocationCallOrder[0]!,
    );
    expect(fakes.finishCustomerDelivery).toHaveBeenCalledWith(
      db,
      { invoiceId: "invoice-a" },
      review.key,
      "fake",
      actor,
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
    expect(fakes.renderInvoicePdf).not.toHaveBeenCalled();
    expect(fakes.saveIssuedPdf).not.toHaveBeenCalled();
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
