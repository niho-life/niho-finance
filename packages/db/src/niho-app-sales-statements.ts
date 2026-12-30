import { assertStatementDate } from "./imports";
import { createHash } from "node:crypto";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import type { NihoAppSalesGroup, WalletTransaction } from "./prisma";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { nihoAppRevisionSchema } from "./niho-app-feed";
import {
  NIHO_APP_SALES_METHOD_LABELS,
  nihoAppSalesCorrection,
  nihoAppSalesDetail,
  sumNihoAppSales,
  type NihoAppSalesPeriod,
} from "./niho-app-sales";
import { toFiscalYearContext } from "./queries";
import type { Tx } from "./transaction";

export const NIHO_APP_SALES_CATEGORY = "niho_app_sales";
const calendarDate = z.custom<CalendarDate>(isCalendarDate);
const amount = z.string().regex(/^-?\d+$/);
const bucket = z.object({
  categoryKey: z.string().nullable(),
  categoryName: z.string().nullable(),
  taxCategoryCode: z.string().nullable(),
  amount,
});
const detail = bucket.extend({
  recordId: z.string(),
  correctsRecordId: z.string().nullable(),
  version: z.number().int().positive(),
  date: calendarDate,
  description: z.string(),
  documentIds: z.array(z.string()),
  bookingStatus: z.enum(["provisional", "final"]).nullable(),
});

const salesSnapshot = z.object({
  kind: z.literal(NIHO_APP_SALES_CATEGORY),
  method: z.enum(["cash", "paypay", "spacemarket", "instabase"]),
  from: calendarDate,
  through: calendarDate,
  details: z.array(detail),
  removed: z.array(detail),
  buckets: z.array(bucket),
  effect: z.enum(["register", "replace", "difference", "unchanged"]),
  basisFrom: z.string().nullable(),
});
export type NihoAppSalesSnapshot = z.infer<typeof salesSnapshot>;

export function nihoAppSalesSnapshot(row: Pick<WalletTransaction, "category" | "raw">) {
  return row.category === NIHO_APP_SALES_CATEGORY ? salesSnapshot.parse(row.raw) : null;
}

export async function ensureNihoAppSalesGroup(
  tx: Tx,
  period: NihoAppSalesPeriod,
  walletId: string,
) {
  const { spotId, method } = period;
  const from = toDbDate(period.from);
  const where = { spotId_method_from: { spotId, method, from } };
  const current = await tx.nihoAppSalesGroup.findUnique({ where });
  if (current && current.walletId !== walletId) {
    throw new SettingsError(
      "この期間の売上は以前の取込口座に属しています。元の口座を接続してください",
    );
  }
  if (current) return current;
  return tx.nihoAppSalesGroup.create({
    data: {
      id: newId(),
      spotId,
      method,
      from,
      through: toDbDate(period.through),
      walletId,
      ready: true,
    },
  });
}

function fingerprint(snapshot: unknown) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

async function appliedSales(db: Db, lastId: string | null) {
  // A closed-period adjustment only contributes while its entry is effective.
  let id = lastId;
  while (id) {
    const row = await db.walletTransaction.findUniqueOrThrow({
      where: { id },
      include: { journalEntry: { select: { status: true } } },
    });
    const snapshot = nihoAppSalesSnapshot(row);
    if (!snapshot) break;
    if (!row.journalEntry || row.journalEntry.status === "posted") return { row, snapshot };
    id = snapshot.effect === "difference" ? snapshot.basisFrom : null;
  }
  return null;
}

export async function nihoAppSalesProjection(db: Db, group: NihoAppSalesGroup) {
  const [records, posted, fiscalYears] = await Promise.all([
    db.nihoAppRecord.findMany({ where: { salesGroupId: group.id }, orderBy: { recordId: "asc" } }),
    appliedSales(db, group.postedId),
    db.fiscalYear.findMany(),
  ]);
  const period = fromDbDate(group.through);
  const details = records.map((record) => {
    const movement = nihoAppRevisionSchema.parse(record.revision);
    if (movement.kind !== "movement") throw new Error("Expected a sales movement");
    return nihoAppSalesDetail(movement, record.salesDocumentIds);
  });
  const previous = posted?.snapshot ?? null;
  const booked = (previous?.details ?? []).map((line) => ({
    ...line,
    amount: BigInt(line.amount),
  }));
  const correction = nihoAppSalesCorrection({
    originalDate: period,
    years: fiscalYears.map(toFiscalYearContext),
    booked,
    current: details,
  });
  const currentDetails = z.array(detail).parse(toAuditJson(details));
  const changedDetails = fingerprint(previous?.details ?? []) !== fingerprint(currentDetails);
  const removed = booked.filter(
    (line) =>
      !details.some((item) => item.recordId === line.recordId && item.version === line.version),
  );
  const difference = sumNihoAppSales([
    ...booked.map((line) => ({ ...line, amount: -line.amount })),
    ...details,
  ]);
  const unchanged = !!previous && difference.length === 0;
  const effect = unchanged
    ? "unchanged"
    : correction?.kind === "difference" || previous?.effect === "difference"
      ? "difference"
      : previous
        ? "replace"
        : "register";
  const buckets = unchanged ? [] : effect === "difference" ? difference : sumNihoAppSales(details);
  const raw = salesSnapshot.parse(
    toAuditJson({
      kind: NIHO_APP_SALES_CATEGORY,
      method: group.method,
      from: fromDbDate(group.from),
      through: period,
      details,
      removed,
      buckets,
      effect,
      basisFrom: posted?.row.id ?? null,
    }),
  );
  const date = correction?.date ?? period;
  const priorDate = posted ? fromDbDate(posted.row.txnDate) : period;
  return {
    raw,
    date: effect === "difference" && date < priorDate ? priorDate : date,
    postable: correction !== null,
    changed: changedDetails || (!previous && details.length > 0),
    amount: buckets.reduce((sum, line) => sum + line.amount, 0n),
    reversalOf: effect === "replace" ? (posted?.row.journalEntryId ?? null) : null,
  };
}

export async function projectNihoAppSalesStatement(
  tx: Tx,
  group: NihoAppSalesGroup,
  batchId: string | null,
  actor: string,
) {
  const projection = await nihoAppSalesProjection(tx, group);
  if (!projection.changed && !group.draftId) {
    await tx.nihoAppSalesGroup.update({ where: { id: group.id }, data: { ready: true } });
    return;
  }
  const id = group.draftId ?? newId();
  if (group.draftId)
    await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${id} FOR UPDATE`;
  const { raw, date } = projection;
  const method = NIHO_APP_SALES_METHOD_LABELS[raw.method];
  const label =
    raw.effect === "difference"
      ? "売上差額"
      : raw.effect === "replace" || raw.effect === "unchanged"
        ? "売上訂正"
        : "売上集計";
  const period = raw.method === "cash" ? raw.from : raw.from.slice(0, 7);
  const status = projection.changed ? "pending" : "ignored";
  const data = {
    walletId: group.walletId,
    importBatchId: batchId,
    txnDate: toDbDate(date),
    amount: projection.amount,
    category: NIHO_APP_SALES_CATEGORY,
    raw,
    descriptionRaw: `${method} ${label}（${period}）`,
    status,
    ignoredReason: status === "ignored" ? "集計の変更が取り消されました" : null,
  } as const;
  await assertStatementDate(tx, data.txnDate);
  await tx.walletTransaction.upsert({
    where: { id },
    update: data,
    create: { id, externalId: `niho_sales:${id}`, ...data },
  });
  await tx.nihoAppSalesGroup.update({
    where: { id: group.id },
    data: { draftId: id, ready: true },
  });
  await appendAuditLog(tx, {
    actor,
    action: "wallet_transaction.niho_app_sales_projection",
    entity: "wallet_transaction",
    entityId: id,
    after: {
      date,
      amount: projection.amount,
      snapshot: fingerprint(raw),
      count: raw.details.length,
    },
  });
}

export function nihoAppSalesFingerprint(
  snapshot: NihoAppSalesSnapshot,
  date: CalendarDate,
): string {
  return fingerprint({ snapshot, date });
}

export async function loadNihoAppSalesHandover(
  db: Db,
  fiscalYearId: string,
  range: { from: CalendarDate; to: CalendarDate },
) {
  const rows = await db.walletTransaction.findMany({
    where: {
      category: NIHO_APP_SALES_CATEGORY,
      OR: [
        { journalEntry: { fiscalYearId } },
        { status: "ignored", txnDate: { gte: toDbDate(range.from), lte: toDbDate(range.to) } },
      ],
    },
    include: { wallet: { select: { name: true } }, journalEntry: { select: { no: true } } },
    orderBy: [{ txnDate: "asc" }, { id: "asc" }],
  });
  return rows.flatMap((row) => {
    const snapshot = nihoAppSalesSnapshot(row);
    if (!snapshot) return [];
    return [
      ...snapshot.details.map((item) => ({ item, state: "内訳" })),
      ...snapshot.removed.map((item) => ({ item, state: "訂正前" })),
    ].map(({ item, state }) => ({
      ...item,
      state,
      method: NIHO_APP_SALES_METHOD_LABELS[snapshot.method],
      periodFrom: snapshot.from,
      periodThrough: snapshot.through,
      entryDate: fromDbDate(row.txnDate),
      journalNo: row.journalEntry?.no ?? null,
      walletName: row.wallet.name,
    }));
  });
}
