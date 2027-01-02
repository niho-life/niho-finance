"use server";

import {
  getPrismaClient,
  scheduleDocumentMail,
  cancelDocumentMailSchedule,
  createConsolidatedInvoice,
  invoiceMailSchema,
  markInvoiceSent,
  markReceiptDelivered,
  resolveReceiptMail,
} from "@niho-finance/db";
import { formatYen } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { reviewedSaleIds } from "@/lib/sales-query";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { deliverReviewedInvoiceMail, type InvoiceMailOutcome } from "../../invoices/_lib/mail";

import { deliverReceiptMail } from "../../invoices/_lib/receipt-mail";

const request = z.object({
  scheduleId: z.uuid().optional(),
  receipt: z.boolean().optional(),
  retryId: z.uuid().optional(),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  key: z.uuid(),
  pdfDocumentId: z.string().max(64).nullable(),
  attachmentIds: z.array(z.string().max(64)).max(5).optional(),
  mail: invoiceMailSchema,
});

/** Each request is one document. Its failure cannot roll back any other delivery. */
export async function sendSaleMailAction(
  value: unknown,
): Promise<ActionResult<InvoiceMailOutcome>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const { id, key, pdfDocumentId, attachmentIds, mail, receipt, retryId } = request.parse(value);
    const by = await actor();
    try {
      if (receipt)
        return await deliverReceiptMail(
          getPrismaClient(),
          id,
          { key, pdfDocumentId, attachmentIds, retryId },
          mail,
          by,
        );
      return await deliverReviewedInvoiceMail(
        getPrismaClient(),
        id,
        { key, pdfDocumentId, attachmentIds, review: { mode: "unsent" } },
        mail,
        { actor: by },
      );
    } catch {
      return { status: "uncertain" };
    } finally {
      revalidatePath("/sales");
      revalidatePath(receipt ? `/sales/receipts/${id}` : `/invoices/${id}`);
    }
  });
}

export async function markSalesSentAction(
  value: unknown,
  receipt = false,
): Promise<ActionResult<{ succeeded: number; failed: number }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const ids = reviewedSaleIds(value);
    const prisma = getPrismaClient();
    const by = await actor();
    let succeeded = 0;
    for (const id of ids) {
      try {
        if (receipt === true) await markReceiptDelivered(prisma, id, { actor: by });
        else await markInvoiceSent(prisma, id, {}, { actor: by, onlyUnsent: true });
        succeeded++;
      } catch {
        // A row may have changed since selection. The remaining rows still need to be recorded.
      }
    }
    revalidatePath("/sales");
    revalidatePath(receipt ? "/sales/receipts/[id]" : "/invoices/[id]", "page");
    return { succeeded, failed: ids.length - succeeded };
  });
}

export async function resolveReceiptMailAction(value: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const { id, key, delivered } = z
      .object({ id: z.string().max(64), key: z.uuid(), delivered: z.boolean() })
      .parse(value);
    await resolveReceiptMail(getPrismaClient(), id, key, delivered, { actor: await actor() });
    revalidatePath("/sales");
    revalidatePath(`/sales/receipts/${id}`);
    return null;
  });
}

export async function consolidateSalesAction(
  value: unknown,
): Promise<ActionResult<{ id: string; difference: string | null }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const ids = reviewedSaleIds(value);
    const { draft, difference } = await createConsolidatedInvoice(getPrismaClient(), ids, {
      actor: await actor(),
    });
    revalidatePath("/sales");
    revalidatePath("/invoices/[id]", "page");
    return {
      id: draft.id,
      difference:
        difference === 0n ? null : `${difference > 0n ? "+" : ""}${formatYen(difference)} 円`,
    };
  });
}

export async function scheduleSaleMailAction(
  value: unknown,
): Promise<ActionResult<{ count: number }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const input = z
      .object({
        scheduledAt: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "送付する日時を選んでください"),
        rows: z.array(request).min(1).max(50),
      })
      .parse(value);
    const timestamp = new Date(`${input.scheduledAt}:00+09:00`);
    const entries = input.rows.map((row) => ({
      target: row.receipt ? { receiptId: row.id } : { invoiceId: row.id },
      timestamp,
      review: {
        pdfDocumentId: row.pdfDocumentId,
        attachmentIds: row.attachmentIds ?? [],
        scheduleId: row.scheduleId,
      },
      mail: row.mail,
    }));
    await scheduleDocumentMail(getPrismaClient(), entries, { actor: await actor() });
    revalidatePath("/sales");
    revalidatePath("/expenses");
    revalidatePath("/actions");
    return { count: entries.length };
  });
}

export async function cancelSaleMailScheduleAction(value: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const { id, receipt, scheduleId } = request
      .pick({ id: true, receipt: true })
      .extend({ scheduleId: z.uuid() })
      .parse(value);
    await cancelDocumentMailSchedule(
      getPrismaClient(),
      receipt ? { receiptId: id } : { invoiceId: id },
      scheduleId,
      { actor: await actor() },
    );
    revalidatePath("/sales");
    revalidatePath("/expenses");
    revalidatePath("/actions");
    revalidatePath(receipt ? `/sales/receipts/${id}` : `/invoices/${id}`);
    return null;
  });
}
