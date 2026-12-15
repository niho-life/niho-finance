import type { getPrismaClient } from "@niho-finance/db";

export async function contractEvidence(db: ReturnType<typeof getPrismaClient>, invoices = false) {
  const rows = await db.document.findMany({
    where: {
      status: { not: "voided" },
      ...(invoices ? { payableEntryId: null, kind: "invoice_in" } : {}),
    },
    select: { id: true, originalName: true },
    orderBy: [{ uploadedAt: "desc" }, { id: "asc" }],
  });
  return rows.map(({ id, originalName }) => ({
    id,
    label: originalName ?? "ファイル名のない証憑",
  }));
}
