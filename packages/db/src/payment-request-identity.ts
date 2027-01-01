import type { Db } from "./audit";
import { todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import type { ExpenseReportStatus } from "./prisma";

export const ACTIVE_PAYMENT_REQUESTS = [
  "draft",
  "pending",
  "returned",
  "payable",
  "paid",
] satisfies ExpenseReportStatus[];

export async function assertInvoiceAvailable(
  db: Db,
  input: {
    documentId: string;
    partnerId?: string | null;
    partnerName?: string | null;
    invoiceNumber?: string | null;
    requestId?: string;
    requesterId?: string;
  },
) {
  const linked = await db.document.findFirst({
    where: { id: input.documentId, payableEntry: { status: "posted" } },
    select: { id: true },
  });
  if (linked && !input.requestId) {
    throw new SettingsError("この請求書は未払として登録済みです", { field: "documentId" });
  }
  const identity =
    input.partnerId && input.invoiceNumber
      ? {
          partner: { OR: [{ id: input.partnerId }, { mergedIntoId: input.partnerId }] },
          invoiceNumber: input.invoiceNumber,
        }
      : null;
  const request = await db.paymentRequest.findFirst({
    where: {
      ...(input.requestId ? { id: { not: input.requestId } } : {}),
      status: { in: ACTIVE_PAYMENT_REQUESTS },
      OR: [{ documentId: input.documentId }, ...(identity ? [identity] : [])],
    },
    select: { id: true, updatedAt: true, submittedAt: true, claimantId: true },
  });
  if (request) {
    const day = todayInJapan(request.submittedAt ?? request.updatedAt);
    const link =
      request.claimantId === input.requesterId ? ` /me/payment-requests/${request.id}` : "";
    throw new SettingsError(
      `この請求書は ${day.slice(5).replace("-", "/")} に支払依頼が出ています。${link}`,
      { field: "documentId" },
    );
  }
  if (input.invoiceNumber && input.partnerName) {
    const names = await db.paymentRequest.findMany({
      where: {
        id: { not: input.requestId },
        status: { in: ACTIVE_PAYMENT_REQUESTS },
        invoiceNumber: input.invoiceNumber,
        ...(input.partnerId ? { partnerId: null } : {}),
      },
      select: { partner: { select: { name: true } }, document: { select: { partnerName: true } } },
    });
    const normalize = (value: string | null) => value?.normalize("NFKC").replace(/\s/g, "");
    if (
      names.some(
        (row) =>
          normalize(row.partner?.name ?? row.document.partnerName) ===
          normalize(input.partnerName!),
      )
    )
      throw new SettingsError("この取引先の同じ請求書番号は登録済みです", {
        field: "invoiceNumber",
      });
  }
  if (!identity && input.invoiceNumber && input.partnerName) {
    const previous = await db.document.findFirst({
      where: {
        id: { not: input.documentId },
        evidenceNumber: input.invoiceNumber,
        payableEntry: { status: "posted" },
        OR: [
          { partnerName: input.partnerName },
          { partner: { name: input.partnerName } },
          { payableEntry: { lines: { some: { partner: { name: input.partnerName } } } } },
        ],
      },
      select: { id: true },
    });
    if (previous)
      throw new SettingsError("この取引先の同じ請求書番号は登録済みです", {
        field: "invoiceNumber",
      });
  }
  if (!identity) return;
  const previous = await db.document.findFirst({
    where: {
      id: { not: input.documentId },
      evidenceNumber: identity.invoiceNumber,
      payableEntry: { status: "posted", lines: { some: { partner: identity.partner } } },
    },
    select: { id: true },
  });
  if (previous)
    throw new SettingsError("この取引先の同じ請求書番号は登録済みです", { field: "invoiceNumber" });
}
