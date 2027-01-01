import type { Db } from "../audit";

import { fromDbDate, fromDbDateOrNull } from "../dates";

import type { listOpenPayables } from "../payables";
import { listUnresolvedFeePayables } from "../payable-withholding";

import type { ActionItem } from "../action-center";

export function loadClaims(db: Db) {
  return db.expenseClaim.findMany({
    where: { status: "submitted", journalEntry: { status: "posted" } },
    select: {
      id: true,
      spentOn: true,
      description: true,
      amount: true,
      documentId: true,
      claimant: { select: { id: true, name: true, email: true } },
      partner: { select: { name: true } },
      account: { select: { name: true } },
    },
  });
}

export async function payableActions(
  db: Db,
  payables: Awaited<ReturnType<typeof listOpenPayables>>,
  outgoingTargets: Set<string>,
) {
  const items: ActionItem[] = [];
  const unresolvedFees = await listUnresolvedFeePayables(db);
  const unresolvedIds = new Set(unresolvedFees.map((row) => row.id));
  for (const row of unresolvedFees) {
    items.push({
      key: `payable:${row.id}`,
      kind: "payment",
      category: "payment",
      date: fromDbDateOrNull(row.txnDate),
      dueDate: fromDbDateOrNull(row.payableDueDate),
      title: row.originalName ?? "受領した請求書",
      partner: row.partner?.name ?? row.partnerName,
      status: "源泉徴収するか未定",
      label: "報酬の種類を選ぶ",
      href: `/payables/${row.id}#fee-withholding`,
    });
  }
  for (const payable of payables) {
    if (
      unresolvedIds.has(payable.documentId) ||
      outgoingTargets.has(`payable:${payable.documentId}`)
    )
      continue;
    items.push({
      key: `payable:${payable.documentId}`,
      kind: "payment",
      category: "payment",
      date: payable.invoiceDate,
      dueDate: payable.dueDate,
      title: payable.title,
      partner: payable.partnerName,
      amount: -payable.remaining,
      status: payable.paid > 0n ? "一部支払" : "支払予定",
      label: "支払を確認",
      href: `/expenses/payables/${payable.documentId}`,
    });
  }
  return items;
}

export function claimActions(
  claims: Awaited<ReturnType<typeof loadClaims>>,
  outgoingTargets: Set<string>,
) {
  const items: ActionItem[] = [];
  for (const claim of claims) {
    if (outgoingTargets.has(`expense:${claim.claimant.id}`)) continue;
    items.push({
      key: `claim:${claim.id}`,
      kind: "payment",
      category: "payment",
      date: fromDbDate(claim.spentOn),
      title: claim.description,
      partner: claim.partner?.name,
      detail: claim.claimant.name ?? claim.claimant.email,
      amount: -claim.amount,
      status: "立替未精算",
      label: "精算を記録",
      href: `/expenses?tab=claims#claimant-${claim.claimant.id}`,
    });
  }
  return items;
}
