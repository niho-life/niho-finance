import { payrollEntrySelect, payrollRedactions, isPayrollPayable } from "./payroll-privacy";
import type { Tx } from "./transaction";
export async function ownTarget(
  tx: Tx,
  on: "partner" | "invoice" | "payable" | "entry",
  id: string,
  payrollDetail: boolean,
  write: boolean,
) {
  if (on === "partner") {
    if (write) await tx.$queryRaw`SELECT id FROM partner WHERE id=${id} FOR UPDATE`;
    const row = await tx.partner.findUnique({ where: { id }, select: { isActive: true } });
    return row?.isActive;
  }
  if (on === "invoice") {
    if (write) await tx.$queryRaw`SELECT id FROM invoice WHERE id=${id} FOR UPDATE`;
    const row = await tx.invoice.findUnique({ where: { id }, select: { status: true } });
    if (row) return row.status !== "void";
    if (write) await tx.$queryRaw`SELECT id FROM receipt WHERE id=${id} FOR UPDATE`;
    const receipt = await tx.receipt.findUnique({ where: { id }, select: { voidedAt: true } });
    return receipt ? receipt.voidedAt === null : undefined;
  }
  if (on === "entry") {
    if (write) await tx.$queryRaw`SELECT id FROM journal_entry WHERE id=${id} FOR UPDATE`;
    const row = await tx.journalEntry.findUnique({
      where: { id },
      select: { ...payrollEntrySelect, status: true, kind: true },
    });
    if (!row || (await payrollRedactions(tx, [row], { payrollDetail })).has(id)) return;
    return row.status === "posted" && row.kind !== "reversal";
  }
  if (write) await tx.$queryRaw`SELECT id FROM document WHERE id=${id} FOR UPDATE`;
  if (write)
    await tx.$queryRaw`SELECT id FROM journal_entry WHERE id=(SELECT payable_entry_id FROM document WHERE id=${id}) FOR UPDATE`;
  const row = await tx.document.findUnique({
    where: { id },
    select: {
      status: true,
      payableEntry: { select: { status: true, sourceKind: true } },
      links: {
        select: {
          journalEntry: { select: { sourceKind: true } },
          walletTransaction: { select: { journalEntry: { select: { sourceKind: true } } } },
        },
      },
    },
  });
  if (!row?.payableEntry || (!payrollDetail && isPayrollPayable({ row }))) return;

  return row.status !== "voided" && row.payableEntry.status === "posted";
}
