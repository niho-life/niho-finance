import type { Db } from "./audit";
import { ACTIVE_SPLIT_CHILD } from "./document-split-scope";
import { expenseEvidenceProblem } from "./evidence-review";

/**
 * Recording an expense from evidence (20-reader §10.5): which documents still wait for their
 * record, and how the person paid the last one.
 */

/** The ids of `ids`, in that order, that the expense form can still record. */
export async function listRecordableEvidenceIds(db: Db, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.document.findMany({
    where: {
      id: { in: [...ids] },
      status: { not: "voided" },
      kind: { not: "statement" },
      OR: [{ payableEntryId: null }, { payableEntry: { status: { not: "posted" } } }],
      links: {
        none: {
          OR: [
            { journalEntry: { status: "posted" } },
            { walletTransaction: { cancelledAt: null, status: "registered" } },
          ],
        },
      },
      expenseClaims: { none: { status: { not: "void" } } },
      expenseWaits: { none: { status: { in: ["waiting", "matched"] } } },
      splitChildren: { none: ACTIVE_SPLIT_CHILD },
    },
    select: {
      id: true,
      evidenceDisposition: true,
      expenseDecision: true,
      relatedEvidenceId: true,
    },
  });
  const open = new Set(rows.filter((row) => !expenseEvidenceProblem(row)).map((row) => row.id));
  return ids.filter((id) => open.has(id));
}

export type LastEvidencePayment =
  { kind: "company"; walletId: string } | { kind: "cash" } | { kind: "owner" };

const walletSelect = { id: true, kind: true, isActive: true } as const;

function paymentOf(
  wallet: { id: string; kind: string; isActive: boolean } | null | undefined,
): LastEvidencePayment | null {
  if (!wallet?.isActive) return null;
  if (wallet.kind === "bank" || wallet.kind === "card") {
    return { kind: "company", walletId: wallet.id };
  }
  return wallet.kind === "cash" || wallet.kind === "owner" ? { kind: wallet.kind } : null;
}

/**
 * How `actor` paid the latest expense they recorded with evidence: an entry typed in, a payment
 * waiting for its statement line, or a claim. `null` when there is none, when the latest is 未払 or
 * an employee's claim, and when its wallet is no longer in use. Cancelled records do not count.
 */
export async function loadLastEvidencePayment(
  db: Db,
  actor: string,
): Promise<LastEvidencePayment | null> {
  const newest = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const [entry, wait, claim] = await Promise.all([
    db.journalEntry.findFirst({
      where: {
        createdBy: actor,
        status: "posted",
        sourceKind: "manual",
        kind: "normal",
        reversalOfId: null,
        documentLinks: { some: {} },
        // 経費, not 収入 with evidence.
        lines: {
          some: { side: "debit", account: { kind: "expense" } },
          none: { side: "credit", account: { kind: "revenue" } },
        },
      },
      orderBy: newest,
      select: {
        createdAt: true,
        manualOpenTrade: { select: { id: true } },
        lines: {
          where: { side: "credit" },
          orderBy: { lineNo: "asc" },
          select: { accountId: true, subAccountId: true },
        },
      },
    }),
    db.expenseWait.findFirst({
      where: {
        createdBy: actor,
        documentId: { not: null },
        OR: [{ status: "waiting" }, { status: "matched", journalEntry: { status: "posted" } }],
      },
      orderBy: newest,
      select: { createdAt: true, wallet: { select: walletSelect } },
    }),
    db.expenseClaim.findFirst({
      where: { createdBy: actor, documentId: { not: null }, status: { not: "void" } },
      orderBy: newest,
      select: { createdAt: true },
    }),
  ]);
  const at = (row: { createdAt: Date } | null) => row?.createdAt.getTime() ?? -1;
  const latest = Math.max(at(entry), at(wait), at(claim));
  if (latest < 0 || at(claim) === latest) return null;
  if (at(wait) === latest) return paymentOf(wait?.wallet);
  if (!entry || entry.manualOpenTrade) return null;
  const wallets = await db.wallet.findMany({
    where: { accountId: { in: entry.lines.map((line) => line.accountId) } },
    select: { ...walletSelect, accountId: true, subAccountId: true },
  });
  const wallet = entry.lines
    .map((line) =>
      wallets.find(
        (row) => row.accountId === line.accountId && row.subAccountId === line.subAccountId,
      ),
    )
    .find(Boolean);
  return paymentOf(wallet);
}
