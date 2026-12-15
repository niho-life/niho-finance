"use server";

import {
  createDocumentIssueRequest,
  decideDocumentIssueRequest,
  getPrismaClient,
  saveDocumentIssueRequest,
  submitDocumentIssueRequest,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  keepInvoicePdfAsDocument,
  keepReceiptPdfAsDocument,
} from "@/app/(app)/invoices/_lib/evidence";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

async function keepIssuedRequestPdf(
  prisma: ReturnType<typeof getPrismaClient>,
  result: { status: string; invoiceId: string | null; receiptId?: string },
  actor: string,
) {
  if (result.status !== "approved") return;
  if (result.invoiceId) await keepInvoicePdfAsDocument(prisma, result.invoiceId, { actor });
  if (result.receiptId)
    await keepReceiptPdfAsDocument(prisma, { receiptId: result.receiptId }, { actor });
}

function refresh(id: string) {
  revalidatePath("/actions");
  revalidatePath("/sales");
  revalidatePath("/expenses");
  revalidatePath("/me/issue-requests");
  revalidatePath(`/me/issue-requests/${id}`);
}

export async function createIssueRequestAction(input: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const request = await createDocumentIssueRequest(
      getPrismaClient(),
      input,
      await selfServiceIdentity(),
    );
    refresh(request.id);
    return { id: request.id };
  });
}

export async function saveIssueRequestAction(id: string, input: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    await saveDocumentIssueRequest(
      getPrismaClient(),
      parseId(id),
      input,
      await selfServiceIdentity(),
    );
    refresh(id);
    return null;
  });
}

export async function submitIssueRequestAction(id: string) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const prisma = getPrismaClient();
    const result = await submitDocumentIssueRequest(prisma, parseId(id), user);
    await keepIssuedRequestPdf(prisma, result, user.email);
    refresh(id);
    return result;
  });
}

export async function decideIssueRequestAction(id: string, input: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const prisma = getPrismaClient();
    const decision = z.object({ approve: z.boolean(), reason: z.string().optional() }).parse(input);
    const result = await decideDocumentIssueRequest(prisma, parseId(id), decision, user);
    await keepIssuedRequestPdf(prisma, result, user.email);
    refresh(id);
    return result;
  });
}
