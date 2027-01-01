"use server";

import {
  copyPaymentNoticeDraft,
  createPaymentNoticeDraft,
  getPrismaClient,
  postPurchaseOrderPayable,
  type SimpleEntryFormInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import { requireBooks } from "@/lib/books-guard";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function createSupplierNoticeAction(input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const selected = z
      .object({
        kind: z.enum(["document", "manual", "copy"]),
        id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
      })
      .parse(input);
    const db = getPrismaClient();
    const options = { actor: await actor() };
    const draft =
      selected.kind === "copy"
        ? await copyPaymentNoticeDraft(db, selected.id, options)
        : await createPaymentNoticeDraft(db, { kind: selected.kind, id: selected.id }, options);
    revalidatePath("/expenses");
    return draft.id;
  });
}

export async function postSupplierOrderPayableAction(
  id: string,
  requestKey: string,
  input: SimpleEntryFormInput,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const request = z
      .object({ id: z.string().max(64), key: z.uuid() })
      .parse({ id, key: requestKey });
    const trade = await postPurchaseOrderPayable(
      getPrismaClient(),
      request.id,
      request.key,
      input,
      { actor: await actor() },
    );
    revalidatePath("/expenses");
    revalidatePath(`/invoices/${id}`);
    return trade;
  });
}
