import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addDocumentMailAttachment,
  cancelDocumentMailSchedule,
  claimScheduledDocumentMail,
  closeStalledDocumentMail,
  createInvoiceDraft,
  finishInvoiceMail,
  finishScheduledDocumentMail,
  issueInvoice,
  holdScheduledDocumentMail,
  newId,
  readDocumentMailSchedule,
  removeDocumentMailAttachment,
  reserveInvoiceMail,
  scheduleDocumentMail,
  voidInvoice,
  type PrismaClient,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "scheduler-test@example.com";
const options = { actor, now: new Date("3280-05-01T00:05:00.000Z") };
const timestamp = new Date("3280-05-01T00:30:00.000Z");

describe.skipIf(!hasTestDatabase)("document mail schedules", () => {
  let db: PrismaClient;
  let partnerId: string;

  beforeAll(async () => {
    db = testPrisma();
    await createFiscalYear(db, { no: 1280, startDate: "3280-04-01", endDate: "3281-03-31" });
    partnerId = (await db.partner.findFirstOrThrow({ where: { kind: "customer" } })).id;
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  async function issued() {
    const draft = await createInvoiceDraft(
      db,
      {
        docType: "quote",
        partnerId,
        issueDate: "3280-04-20",
        dueDate: "3280-05-31",
        pricesIncludeTax: false,
        title: "架空の見積り",
        lines: [
          { name: "架空作業", quantity: "1", unitPrice: "1000", taxCategoryCode: "sales_10" },
        ],
      },
      options,
    );
    return issueInvoice(db, draft.id, options);
  }

  function schedule(invoiceId: string, attachmentIds: string[] = []) {
    return {
      target: { invoiceId },
      timestamp,
      review: { pdfDocumentId: null, attachmentIds },
      mail: {
        to: ["receiver@example.com"],
        cc: ["copy@example.com"],
        subject: "架空の見積り",
        text: "見積りをお送りします",
      },
    };
  }

  it("claims a due reservation once and uses the confirmed message and files", async () => {
    const invoice = await issued();
    const ref = { invoiceId: invoice.id };
    const documentId = newId();
    await db.document.create({
      data: {
        id: documentId,
        kind: "other",
        storageKey: "scheduler-test/" + documentId,
        sha256: "313".padEnd(64, "0"),
        mime: "application/pdf",
        byteSize: 100,
        source: "upload",
        uploadedBy: actor,
      },
    });
    await addDocumentMailAttachment(db, ref, documentId, "予約時の案内.pdf", options);
    const file = await db.documentMailAttachment.findFirstOrThrow({ where: ref });
    await scheduleDocumentMail(db, [schedule(invoice.id, [file.id])], options);
    await removeDocumentMailAttachment(db, ref, file.id, options);
    await expect(voidInvoice(db, invoice.id, { reason: "見直し" }, options)).rejects.toThrow(
      "送付予約",
    );
    expect(await claimScheduledDocumentMail(db, options.now)).toBeNull();
    const claimed = await Promise.all([
      claimScheduledDocumentMail(db, timestamp),
      claimScheduledDocumentMail(db, timestamp),
    ]);
    expect(claimed.filter(Boolean)).toHaveLength(1);
    const row = claimed.find(Boolean)!;
    expect(readDocumentMailSchedule(row)).toMatchObject({
      scheduledBy: actor,
      mail: { cc: ["copy@example.com"] },
      files: [{ filename: "予約時の案内.pdf" }],
    });
    const review = { key: row.id, pdfDocumentId: null, review: { mode: "unsent" as const } };
    await expect(reserveInvoiceMail(db, invoice.id, review, options)).resolves.toBe("unavailable");
    await expect(
      reserveInvoiceMail(db, invoice.id, { ...review, scheduleId: row.id }, options),
    ).resolves.toBe("reserved");
    await finishInvoiceMail(
      db,
      invoice.id,
      row.id,
      { status: "succeeded", sentTo: "receiver@example.com", subject: "架空" },
      options,
    );
    await finishScheduledDocumentMail(db, row, { sent: true }, options);
    const completed = await db.documentMailSchedule.findUniqueOrThrow({ where: { id: row.id } });
    expect(completed.status).toBe("sent");
    expect(completed.finishedAt).toBeInstanceOf(Date);
    expect(await claimScheduledDocumentMail(db, timestamp)).toBeNull();
  });

  it("holds due reservations until a new review and keeps a refused login pending", async () => {
    const invoice = await issued();
    const input = schedule(invoice.id);
    await scheduleDocumentMail(db, [input], options);
    expect(await holdScheduledDocumentMail(db, timestamp, options)).toBe(1);
    expect(await holdScheduledDocumentMail(db, timestamp, options)).toBe(0);
    expect(await claimScheduledDocumentMail(db, timestamp)).toBeNull();
    const row = await db.documentMailSchedule.findFirstOrThrow({ where: input.target });
    expect(row.heldAt).toEqual(timestamp);
    expect(
      await db.auditLog.count({ where: { entityId: invoice.id, action: "document.mail.hold" } }),
    ).toBe(1);
    const next = new Date(timestamp.getTime() + 1800000);
    await scheduleDocumentMail(
      db,
      [{ ...input, timestamp: next, review: { ...input.review, scheduleId: row.id } }],
      options,
    );
    const claimed = await claimScheduledDocumentMail(db, next);
    expect(claimed).toMatchObject({ id: row.id, heldAt: null });
    await finishScheduledDocumentMail(
      db,
      claimed!,
      { sent: false, failure: "mail_sender" },
      options,
    );
    expect(await claimScheduledDocumentMail(db, next, next)).toBeNull();
    const retry = await claimScheduledDocumentMail(db, new Date(next.getTime() + 1));
    expect(retry?.id).toBe(row.id);
    await finishScheduledDocumentMail(db, retry!, { sent: false, failure: "retryable" }, options);
    expect(
      await db.documentMailSchedule.findUniqueOrThrow({ where: { id: row.id } }),
    ).toMatchObject({ status: "failed" });
  });

  it("keeps cancellations out of the queue and makes interrupted sends fail without retrying", async () => {
    const first = await issued();
    await scheduleDocumentMail(db, [schedule(first.id)], options);
    const canceled = await db.documentMailSchedule.findFirstOrThrow({
      where: { invoiceId: first.id },
    });
    await cancelDocumentMailSchedule(db, { invoiceId: first.id }, canceled.id, options);
    expect(await claimScheduledDocumentMail(db, timestamp)).toBeNull();

    const second = await issued();
    await scheduleDocumentMail(db, [schedule(second.id)], options);
    const claimed = await claimScheduledDocumentMail(db, timestamp);
    expect(claimed).toMatchObject({ invoiceId: second.id, status: "processing" });
    await closeStalledDocumentMail(db, new Date("3280-05-01T01:00:00.000Z"), options);
    expect(
      await db.documentMailSchedule.findUniqueOrThrow({ where: { id: claimed!.id } }),
    ).toMatchObject({ status: "failed" });
    expect(await claimScheduledDocumentMail(db, timestamp)).toBeNull();
  });
});
