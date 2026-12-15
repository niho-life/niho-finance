"use server";

import { getPrismaClient, invoiceMailSchema } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { deliverReviewedInvoiceMail, type InvoiceMailOutcome } from "../../invoices/_lib/mail";

const request = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  key: z.uuid(),
  pdfDocumentId: z.string().max(64).nullable(),
  mail: invoiceMailSchema,
});

/** Each request is one document. Its failure cannot roll back any other delivery. */
export async function sendSaleMailAction(
  value: unknown,
): Promise<ActionResult<InvoiceMailOutcome>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const { id, key, pdfDocumentId, mail } = request.parse(value);
    const by = await actor();
    try {
      return await deliverReviewedInvoiceMail(
        getPrismaClient(),
        id,
        { key, pdfDocumentId, review: { mode: "unsent" } },
        mail,
        { actor: by },
      );
    } catch {
      return { status: "uncertain" };
    } finally {
      revalidatePath("/sales");
      revalidatePath(`/invoices/${id}`);
    }
  });
}
