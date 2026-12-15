"use server";

import {
  getPrismaClient,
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
  receipt: z.boolean().optional(),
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
    const { id, key, pdfDocumentId, attachmentIds, mail, receipt } = request.parse(value);
    const by = await actor();
    try {
      if (receipt)
        return await deliverReceiptMail(
          getPrismaClient(),
          id,
          { key, pdfDocumentId, attachmentIds },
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
