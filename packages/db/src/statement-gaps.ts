import {
  addDays,
  addMonthsClamped,
  dateParts,
  daysBetween,
  formatMonthDay,
  lastDayOfMonth,
  type CalendarDate,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { Prisma } from "./prisma";
import { idField, requiredDate } from "./schemas/fields";
import { statementSourceInputSchema } from "./schemas/imports";
import type { WriteOptions } from "./settings";
import { runInTransaction, type Tx } from "./transaction";

export interface StatementCoverage {
  walletId: string;
  walletName: string;
  kind: "bank" | "card" | "other";
  through: CalendarDate;
  statementUrl: string | null;
  gap: { from: CalendarDate; to: CalendarDate | null } | null;
}

type Kind = StatementCoverage["kind"];
type Gap = NonNullable<StatementCoverage["gap"]>;

export function statementThrough(
  kind: Kind,
  periodTo: CalendarDate,
  executed: CalendarDate,
): CalendarDate {
  if (periodTo > executed) return executed;
  if (kind === "card") return periodTo;
  const { year, month } = dateParts(periodTo);
  const end = lastDayOfMonth(year, month);
  const yesterday = addDays(executed, -1);
  const inferred = end < yesterday ? end : yesterday;
  return inferred > periodTo ? inferred : periodTo;
}

export function statementGap(
  kind: Kind,
  through: CalendarDate,
  today: CalendarDate,
  until?: CalendarDate,
): StatementCoverage["gap"] {
  const previousEnd = addDays(today, -dateParts(today).day);
  const target = until && until < previousEnd ? until : previousEnd;
  if (through >= target) return null;
  if (kind === "card") {
    return daysBetween(through, today) > 45 ? { from: through, to: null } : null;
  }
  return { from: addDays(through, 1), to: target };
}

export function formatStatementGap(gap: Gap, today: CalendarDate): string {
  const cutoff = addMonthsClamped(today, -12);
  function display(date: CalendarDate) {
    const short = formatMonthDay(date);
    return date < cutoff ? `${dateParts(date).year}/${short}` : short;
  }
  return gap.to ? `${display(gap.from)}〜${display(gap.to)}` : `${display(gap.from)} より後`;
}

const sourceWhere = {
  isActive: true,
  kind: { in: ["bank", "card", "other"] },
  bankApiStatus: null,
  nihoAppLink: null,
} satisfies Prisma.WalletWhereInput;

const sourceSelect = {
  statementUrl: true,
  statementReminder: true,
  statementNoneThrough: true,
} as const;

export async function getStatementSource(db: Db, walletId: string) {
  const row = await db.wallet.findFirst({
    where: { ...sourceWhere, id: walletId },
    select: sourceSelect,
  });
  return row && { ...row, statementNoneThrough: fromDbDateOrNull(row.statementNoneThrough) };
}

interface BatchDates {
  walletId: string;
  periodTo: Date;
  executedAt: Date;
}

/**
 * Within a month the two maxima give the same coverage as taking the maximum per batch.
 * A later month always wins. Future-dated periods form a separate group capped at execution.
 */
async function coverageDates(db: Db, walletIds: string[]) {
  if (!walletIds.length) return [];
  return db.$queryRaw<BatchDates[]>`
    WITH batches AS (
      SELECT wallet_id, period_to, executed_at,
             period_to > (executed_at AT TIME ZONE 'Asia/Tokyo')::date AS future
      FROM import_batch
      WHERE wallet_id IN (${Prisma.join(walletIds)})
        AND source = 'csv' AND cancelled_at IS NULL AND error IS NULL AND period_to IS NOT NULL
    )
    SELECT DISTINCT ON (wallet_id, future)
      wallet_id AS "walletId", max(period_to) AS "periodTo", max(executed_at) AS "executedAt"
    FROM batches
    GROUP BY wallet_id, future, CASE WHEN NOT future THEN date_trunc('month', period_to) END
    ORDER BY wallet_id, future, max(period_to) DESC
  `;
}

/** Include the page link even before the first import, when coverage is still unknown. */
export async function listStatementSources(
  db: Db,
  today: CalendarDate,
  options: { until?: CalendarDate; walletId?: string } = {},
) {
  const wallets = await db.wallet.findMany({
    where: { ...sourceWhere, ...(options.walletId ? { id: options.walletId } : {}) },
    select: { id: true, name: true, kind: true, ...sourceSelect },
    orderBy: { id: "asc" },
  });
  const batches = await coverageDates(
    db,
    wallets.map(({ id }) => id),
  );
  const kinds = new Map(wallets.map(({ id, kind }) => [id, kind as Kind]));
  const throughById = new Map<string, CalendarDate>();
  for (const batch of batches) {
    const kind = kinds.get(batch.walletId);
    if (!kind) continue;
    const date = statementThrough(kind, fromDbDate(batch.periodTo), todayInJapan(batch.executedAt));
    const previous = throughById.get(batch.walletId);
    if (!previous || previous < date) throughById.set(batch.walletId, date);
  }
  return wallets.map((wallet) => {
    const { id: walletId, name: walletName, statementUrl, statementReminder } = wallet;
    const imported = throughById.get(walletId);
    if (!imported) return { walletId, statementUrl, coverage: null };
    const none = fromDbDateOrNull(wallet.statementNoneThrough);
    const through = none && none > imported ? none : imported;
    const kind = wallet.kind as Kind;
    const coverage: StatementCoverage = {
      walletId,
      walletName,
      kind,
      through,
      statementUrl,
      gap: statementReminder ? statementGap(kind, through, today, options.until) : null,
    };
    return { walletId, statementUrl, coverage };
  });
}

export async function listStatementCoverage(
  db: Db,
  today: CalendarDate,
  options: { until?: CalendarDate } = {},
): Promise<StatementCoverage[]> {
  const sources = await listStatementSources(db, today, options);
  return sources.flatMap(({ coverage }) => (coverage ? [coverage] : []));
}

async function lockSource(tx: Tx, walletId: string) {
  await tx.$queryRaw`SELECT id FROM wallet WHERE id = ${walletId} FOR UPDATE`;
  const source = await getStatementSource(tx, walletId);
  if (!source) throw new SettingsError("明細の取り寄せを設定できる口座を選んでください");
  return source;
}

export async function updateStatementSource(
  db: Db,
  input: { walletId: string; statementUrl: string | null; statementReminder: boolean },
  options: WriteOptions,
): Promise<void> {
  const { walletId, ...after } = statementSourceInputSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    const { statementUrl, statementReminder } = await lockSource(tx, walletId);
    if (statementUrl === after.statementUrl && statementReminder === after.statementReminder) {
      return;
    }
    await tx.wallet.update({ where: { id: walletId }, data: after });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "wallet",
      entityId: walletId,
      action: "wallet.update_statement_source",
      before: { statementUrl, statementReminder },
      after,
    });
  });
}

/** Records the last day of the period the screen showed (`through`), even if more is missing now. */
export async function markStatementNone(
  db: Db,
  input: { walletId: string; through: CalendarDate; today: CalendarDate },
  options: WriteOptions,
): Promise<CalendarDate> {
  const walletId = idField("口座").parse(input.walletId);
  const through = requiredDate("日付").parse(input.through);
  const today = requiredDate("日付").parse(input.today);
  return runInTransaction(db, async (tx) => {
    const source = await lockSource(tx, walletId);
    const [row] = await listStatementSources(tx, today, { walletId });
    const gap = row?.coverage?.gap;
    if (!gap || through < gap.from || through > (gap.to ?? today)) {
      throw new SettingsError("未取込の期間が変わりました。画面を読み込み直してください");
    }
    await tx.wallet.update({
      where: { id: walletId },
      data: { statementNoneThrough: toDbDate(through) },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "wallet",
      entityId: walletId,
      action: "wallet.statement_none",
      before: { statementNoneThrough: source.statementNoneThrough },
      after: { statementNoneThrough: through },
    });
    return through;
  });
}

export async function clearStatementNone(
  db: Db,
  walletId: string,
  options: WriteOptions,
): Promise<void> {
  const id = idField("口座").parse(walletId);
  await runInTransaction(db, async (tx) => {
    const { statementNoneThrough } = await lockSource(tx, id);
    if (!statementNoneThrough) return;
    await tx.wallet.update({ where: { id }, data: { statementNoneThrough: null } });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "wallet",
      entityId: id,
      action: "wallet.clear_statement_none",
      before: { statementNoneThrough },
      after: { statementNoneThrough: null },
    });
  });
}
