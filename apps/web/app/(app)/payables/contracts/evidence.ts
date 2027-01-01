import { documentFoodRate, type getPrismaClient } from "@niho-finance/db";

/** `invoices`: the received invoices not yet booked, each with the rate of food written on it. */
export async function contractEvidence(db: ReturnType<typeof getPrismaClient>, invoices = false) {
  const rows = await db.document.findMany({
    where: {
      status: { not: "voided" },
      ...(invoices ? { payableEntryId: null, kind: "invoice_in" } : {}),
    },
    select: { id: true, originalName: true, extraction: invoices },
    orderBy: [{ uploadedAt: "desc" }, { id: "asc" }],
  });
  return rows.map(({ id, originalName, extraction }) => ({
    id,
    label: originalName ?? "ファイル名のない証憑",
    evidenceRate: documentFoodRate(extraction),
  }));
}
