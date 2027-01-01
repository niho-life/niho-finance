import type { CalendarDate, SourceKind, WalletTransactionStatus } from "@niho-finance/ledger";
import type { ActorOptions } from "./actor-types";
import { appendAuditLog, type Db } from "./audit";
import { voidJournalEntryWithOpenDate } from "./entries";
import { SettingsError } from "./errors";
import { assertStatementDate } from "./imports";
import type { Prisma } from "./prisma";
import { reopenStatementSchema, type ReopenStatementInput } from "./schemas";
import { runInTransaction, type Tx } from "./transaction";

export type StatementErrorCode =
  | "STATEMENT_NOT_FOUND"
  | "STATEMENT_NOT_PENDING"
  | "STATEMENT_NOT_SETTLED"
  | "WALLET_INACTIVE"
  | "ZERO_AMOUNT"
  | "CANDIDATE_MISMATCH"
  | "PERSONAL_USE_REQUIRES_TRANSFER"
  | "EXPENSE_WAIT"
  /** The line paid an invoice (請求, #16): it is reopened by cancelling that payment there. */
  | "INVOICE_PAYMENT"
  /** The line paid 立替精算 (#21): it is reopened by cancelling that payment there. */
  | "EXPENSE_PAYMENT";

/**
 * A statement line that cannot be settled or reopened as asked. A `SettingsError`, so that the web's
 * `toActionError` shows the owner-facing message (on `field` when there is one).
 */
export class StatementError extends SettingsError {
  readonly code: StatementErrorCode;

  constructor(code: StatementErrorCode, message: string, options: { field?: string } = {}) {
    super(message, options);
    this.name = "StatementError";
    this.code = code;
  }
}

export const NOT_FOUND = "明細が見つかりません。画面を読み込み直してください";
export const NOT_PENDING = "この明細は処理済みです。画面を読み込み直してください";
export const ZERO_AMOUNT = "金額が 0 円の明細は無視だけできます";
export const CANDIDATE_MISMATCH = "相手の明細と金額か日付が合いません。候補から選び直してください";
export const EXPENSE_WAIT_MATCH_DAYS = 3;

export function normalizedExpensePartner(value: string | null): string {
  return (value ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ");
}

// ---------------------------------------------------------------------------
// Shared: rows, locks and the ledger context
// ---------------------------------------------------------------------------

export const rowInclude = {
  wallet: {
    select: {
      id: true,
      name: true,
      kind: true,
      accountId: true,
      subAccountId: true,
      defaultSegmentId: true,
      isActive: true,
    },
  },
} as const;

export type LockedRow = Prisma.WalletTransactionGetPayload<{ include: typeof rowInclude }>;

/** Locks statement lines (`FOR UPDATE`) in id order, then loads them with their wallet. */
export async function lockRows(tx: Tx, ids: readonly string[]): Promise<Map<string, LockedRow>> {
  const sorted = [...new Set(ids)].sort();
  for (const id of sorted) {
    await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${id} FOR UPDATE`;
  }
  const rows = await tx.walletTransaction.findMany({
    where: { cancelledAt: null, id: { in: sorted } },
    include: rowInclude,
  });
  return new Map(rows.map((row) => [row.id, row]));
}

export function requireRow(rows: ReadonlyMap<string, LockedRow>, id: string): LockedRow {
  const row = rows.get(id);
  if (!row) throw new StatementError("STATEMENT_NOT_FOUND", NOT_FOUND);
  return row;
}

export function assertPending(row: LockedRow, field?: string): void {
  if (row.category === "niho_app_sales") {
    throw new SettingsError("売上集計の内訳を確認してから登録してください");
  }
  if (row.status === "pending") return;
  const message = field ? "相手の明細は処理済みです。画面を読み込み直してください" : NOT_PENDING;
  throw new StatementError("STATEMENT_NOT_PENDING", message, field ? { field } : {});
}

export function assertWalletActive(row: LockedRow, field?: string): void {
  if (row.wallet.isActive) return;
  throw new StatementError(
    "WALLET_INACTIVE",
    `口座「${row.wallet.name}」は無効です。設定 › 口座 で有効にしてください`,
    field ? { field } : {},
  );
}

export function assertNonZero(row: LockedRow): void {
  if (row.amount === 0n) throw new StatementError("ZERO_AMOUNT", ZERO_AMOUNT);
}

export interface StatementWriteOptions extends ActorOptions {
  /** Settled by a rule without the owner (§11): `autoPosted = true` on the line. */
  autoPosted?: boolean;
}

/** What the audit log keeps of a statement line (15 §1). */
export function snapshot(row: {
  status: WalletTransactionStatus;
  journalEntryId: string | null;
  ignoredReason: string | null;
  ruleId: string | null;
  autoPosted: boolean;
  note: string | null;
}) {
  return {
    status: row.status,
    journalEntryId: row.journalEntryId,
    ignoredReason: row.ignoredReason,
    ruleId: row.ruleId,
    autoPosted: row.autoPosted,
    note: row.note,
  };
}

/** A stored suggestion without its `error` (the line was settled after all). */
export function clearedSuggestion(suggestion: Prisma.JsonValue): Prisma.InputJsonValue | undefined {
  if (!suggestion || typeof suggestion !== "object" || Array.isArray(suggestion)) return undefined;
  if (!("error" in suggestion) || suggestion.error === null) return undefined;
  return { ...suggestion, error: null };
}

interface Settlement {
  status: "registered" | "transfer" | "ignored";
  journalEntryId: string | null;
  ignoredReason: string | null;
  ruleId: string | null;
}

const SETTLE_ACTIONS = {
  registered: "wallet_transaction.register",
  transfer: "wallet_transaction.transfer",
  ignored: "wallet_transaction.ignore",
} as const;

export async function markSettled(
  tx: Tx,
  row: LockedRow,
  settlement: Settlement,
  options: StatementWriteOptions & { reason?: string | null },
): Promise<void> {
  const suggestion = clearedSuggestion(row.suggestion);
  const updated = await tx.walletTransaction.update({
    where: { id: row.id },
    data: {
      ...settlement,
      settledAt: new Date(),
      autoPosted: options.autoPosted ?? false,
      ...(suggestion === undefined ? {} : { suggestion }),
    },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: SETTLE_ACTIONS[settlement.status],
    entity: "wallet_transaction",
    entityId: row.id,
    before: snapshot(row),
    after: snapshot(updated),
    reason: options.reason ?? null,
  });
}

/**
 * 明細を登録済みにする for an entry another module posted for the line (請求の入金 18 §5.2, 支払
 * 25 §4.2): pending → registered with `journalEntryId`, `settledAt` and the audit log
 * `wallet_transaction.register`, as 登録 does. The caller checked the line (its wallet and amount)
 * under the line's lock in the same transaction; the lock is taken again here (re-entrant).
 */
export async function settleWalletTransactionWithEntry(
  tx: Tx,
  lineId: string,
  entryId: string,
  options: ActorOptions,
): Promise<void> {
  const row = requireRow(await lockRows(tx, [lineId]), lineId);
  assertPending(row);
  await markSettled(
    tx,
    row,
    { status: "registered", journalEntryId: entryId, ignoredReason: null, ruleId: null },
    { actor: options.actor },
  );
}

export interface ReopenResult {
  /** A stale undo leaves the current settlement in place. */
  skippedCount?: number;
  /** The lines back to pending (both lines of a transfer pair). */
  reopenedIds: string[];
  /** The reversal that cancelled the entry; `null` when nothing was voided. */
  reversal: { id: string; no: number; entryDate: CalendarDate } | null;
}

/**
 * 未処理に戻す (15 §1, §7): ignored → pending (the reason is optional). registered / transfer →
 * pending with a reason: the entry is voided with `voidJournalEntryWithOpenDate` (a reversal, on the
 * first open date when its month is closed) unless it is voided already, and every line pointing at
 * it goes back to pending. Nothing posted is rewritten.
 */
export async function reopenWalletTransaction(
  db: Db,
  id: string,
  input: ReopenStatementInput,
  options: ActorOptions & { payrollDetail?: boolean },
): Promise<ReopenResult> {
  const data = reopenStatementSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    // The lines of the entry are locked together, in id order, before the entry: two reopens of a
    // transfer pair cannot deadlock.
    const peek = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id },
      select: {
        journalEntryId: true,
        amount: true,
        depositAllocations: { where: { cancelledAt: null }, select: { journalEntryId: true } },
      },
    });
    if (!peek) throw new StatementError("STATEMENT_NOT_FOUND", NOT_FOUND);
    const { lockOutgoingAllocations, cancelOutgoingAllocations } =
      await import("./statement-deposits");
    const outgoing =
      peek.amount < 0n && peek.depositAllocations.length
        ? await lockOutgoingAllocations(tx, id, peek.depositAllocations[0]!.journalEntryId)
        : null;
    const entryId = peek.journalEntryId;
    const siblings = entryId
      ? await tx.walletTransaction.findMany({
          where: { cancelledAt: null, journalEntryId: entryId },
          select: { id: true },
        })
      : [];
    const rows = await lockRows(tx, [id, ...siblings.map((sibling) => sibling.id)]);
    const row = requireRow(rows, id);
    if (
      data.expectedJournalEntryId !== undefined &&
      row.journalEntryId !== data.expectedJournalEntryId
    ) {
      return { reopenedIds: [], reversal: null, skippedCount: 1 };
    }
    if (row.category === "niho_app_sales") {
      throw new SettingsError("売上集計の訂正は、連携元の記録を修正して同期してください");
    }
    if (row.status === "pending") {
      throw new StatementError(
        "STATEMENT_NOT_SETTLED",
        "この明細は未処理です。画面を読み込み直してください",
      );
    }
    const allocations = await tx.depositAllocation.findMany({
      where: { statementId: row.id, cancelledAt: null },
      select: { journalEntryId: true },
    });
    if (allocations.length && row.amount < 0n) {
      if (!outgoing) throw new SettingsError("明細が変わりました。画面を読み込み直してください");
      if (!data.reason) throw new SettingsError("理由を入力してください", { field: "reason" });
      const reversals = await cancelOutgoingAllocations(tx, outgoing, data.reason, options);
      return { reopenedIds: [row.id], reversal: reversals.get(row.journalEntryId!)! };
    }
    if (allocations.length) {
      throw new StatementError(
        "INVOICE_PAYMENT",
        "この明細は入金照合の画面で配分を取り消してください",
      );
    }
    if (row.journalEntryId !== entryId) {
      throw new StatementError(
        "STATEMENT_NOT_SETTLED",
        "この明細は別の操作で変わりました。画面を読み込み直してください",
      );
    }
    if (row.status === "ignored") await assertStatementDate(tx, row.txnDate);
    const reopen = async (target: LockedRow) => {
      const updated = await tx.walletTransaction.update({
        where: { id: target.id },
        data: {
          status: "pending",
          journalEntryId: null,
          ignoredReason: null,
          settledAt: null,
          ruleId: null,
          autoPosted: false,
        },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "wallet_transaction.reopen",
        entity: "wallet_transaction",
        entityId: target.id,
        before: snapshot(target),
        after: snapshot(updated),
        reason: data.reason,
      });
    };

    if (!entryId) {
      await reopen(row);
      return { reopenedIds: [row.id], reversal: null };
    }
    await tx.$queryRaw`SELECT "id" FROM "journal_entry" WHERE "id" = ${entryId} FOR UPDATE`;
    const entry = await tx.journalEntry.findUniqueOrThrow({
      where: { id: entryId },
      select: { status: true, sourceKind: true, sourceId: true },
    });
    // A payment of an invoice (請求, decision 2026-10-29): the document holds the payment, so the
    // line goes back only by cancelling that payment on the invoice (入金の取消).
    if (entry.sourceKind === "invoice") {
      const invoice = entry.sourceId
        ? await tx.invoice.findUnique({ where: { id: entry.sourceId }, select: { number: true } })
        : null;
      throw new StatementError(
        "INVOICE_PAYMENT",
        `この明細は${invoice ? `請求書 ${invoice.number} の` : "請求書の"}入金に充てています。未処理に戻すには、請求の画面で入金を取り消してください`,
      );
    }
    // A payment of 立替精算 (23-users-and-expenses §5.2): the same as an invoice's payment.
    if (entry.sourceKind === "expense") {
      throw new StatementError(
        "EXPENSE_PAYMENT",
        "この明細は立替精算の支払に充てています。未処理に戻すには、立替精算の画面で支払を取り消してください",
      );
    }
    const payrollPayout = await tx.payrollPayout.findUnique({
      where: { statementLineId: row.id },
    });
    if (payrollPayout && payrollPayout.voidedAt === null) {
      if (!options.payrollDetail)
        throw new SettingsError("給与を扱う権限がありません。管理者に確認してください");
      let reversal: ReopenResult["reversal"] = null;
      if (
        entry.sourceKind === "payroll" &&
        entry.sourceId === `payout:${row.id}` &&
        entry.status === "posted"
      ) {
        if (!data.reason) throw new SettingsError("理由を入力してください", { field: "reason" });
        const voided = await voidJournalEntryWithOpenDate(
          tx,
          entryId,
          { reason: data.reason },
          { actor: options.actor, owner: "payroll" },
        );
        reversal = {
          id: voided.reversal.id,
          no: voided.reversal.no,
          entryDate: voided.reversal.entryDate,
        };
      }
      const cancelledAt = new Date();
      const cancelled = await tx.payrollPayout.update({
        where: { id: payrollPayout.id },
        data: { voidedAt: cancelledAt },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "payroll.payout.cancel",
        entity: "payroll_payout",
        entityId: payrollPayout.id,
        before: payrollPayout,
        after: cancelled,
        reason: data.reason,
      });
      await reopen(row);
      return { reopenedIds: [row.id], reversal };
    }
    // 照合 (the line was matched to an entry posted otherwise: by hand, or for the other line of a
    // transfer): only this line is unlinked; the entry stays as it is.
    if (!ownsEntry(entry, row.id)) {
      await reopen(row);
      return { reopenedIds: [row.id], reversal: null };
    }
    if (entry.status === "posted" && !data.reason) {
      throw new SettingsError("理由を入力してください", { field: "reason" });
    }
    // A line linked meanwhile (照合 before this transaction locked the entry) goes back too.
    const linked = await tx.walletTransaction.findMany({
      where: { cancelledAt: null, journalEntryId: entryId },
      select: { id: true },
    });
    const late = linked.map((item) => item.id).filter((item) => !rows.has(item));
    for (const [lateId, lateRow] of await lockRows(tx, late)) rows.set(lateId, lateRow);

    let reversal: ReopenResult["reversal"] = null;
    if (entry.status === "posted") {
      const voided = await voidJournalEntryWithOpenDate(
        tx,
        entryId,
        { reason: data.reason },
        { actor: options.actor },
      );
      reversal = {
        id: voided.reversal.id,
        no: voided.reversal.no,
        entryDate: voided.reversal.entryDate,
      };
    }
    const targets = [...rows.values()]
      .filter((target) => target.journalEntryId === entryId)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const target of targets) await reopen(target);
    return { reopenedIds: targets.map((target) => target.id), reversal };
  });
}

export function ownsEntry(
  entry: { sourceKind: SourceKind; sourceId: string | null },
  lineId: string,
) {
  return entry.sourceKind === "wallet_txn" && entry.sourceId === lineId;
}
