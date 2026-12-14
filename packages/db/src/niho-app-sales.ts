import {
  abs,
  buildStatementEntry,
  dateParts,
  firstOpenDate,
  lastDayOfMonth,
  parseCalendarDate,
  type CalendarDate,
  type FiscalYearContext,
  type JournalEntryInput,
  type JournalLineInput,
  type SimpleEntryContext,
} from "@niho-finance/ledger";
import type { z } from "zod";
import { todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import {
  nihoAppDescription,
  nihoAppSignedYen,
  type NihoAppMovement,
  type nihoAppBookingSchema,
} from "./niho-app-feed";

type Booking = z.infer<typeof nihoAppBookingSchema>;
export type NihoAppSalesMethod = "cash" | "paypay" | Booking["provider"];

export const NIHO_APP_SALES_METHOD_LABELS: Record<NihoAppSalesMethod, string> = {
  cash: "現金",
  paypay: "PayPay",
  spacemarket: "スペースマーケット",
  instabase: "インスタベース",
};

export interface NihoAppSalesPeriod {
  spotId: string;
  method: NihoAppSalesMethod;
  from: CalendarDate;
  through: CalendarDate;
}

function monthEnd(date: CalendarDate): CalendarDate {
  const { year, month } = dateParts(date);
  return lastDayOfMonth(year, month);
}

/** Booking metadata is normalized independently of the upstream wire contract. */
export function nihoAppSalesPeriod(
  spotId: string,
  movement: NihoAppMovement,
  booking = movement.booking,
): NihoAppSalesPeriod | null {
  if (movement.type !== "sale" && movement.type !== "refund") return null;
  const date = todayInJapan(new Date(movement.occurredAt));
  if (booking) {
    const from = parseCalendarDate(booking.usageMonth);
    return { spotId, method: booking.provider, from, through: monthEnd(from) };
  }
  if (movement.method === "cash") return { spotId, method: "cash", from: date, through: date };
  if (movement.method === "paypay")
    return {
      spotId,
      method: "paypay",
      from: `${date.slice(0, 7)}-01` as CalendarDate,
      through: monthEnd(date),
    };
  return null;
}

export interface NihoAppSalesDetail {
  recordId: string;
  correctsRecordId: string | null;
  version: number;
  date: CalendarDate;
  description: string;
  categoryKey: string | null;
  categoryName: string | null;
  taxCategoryCode: string | null;
  amount: bigint;
  documentIds: readonly string[];
  bookingStatus: Booking["status"] | null;
}

export function nihoAppSalesDetail(
  movement: NihoAppMovement,
  documentIds: readonly string[],
  booking = movement.booking,
): NihoAppSalesDetail {
  return {
    recordId: movement.recordId,
    correctsRecordId: movement.correctsRecordId ?? null,
    version: movement.version,
    date: todayInJapan(new Date(movement.occurredAt)),
    description: nihoAppDescription(movement),
    categoryKey: movement.categoryKey,
    categoryName: movement.categoryName,
    taxCategoryCode: movement.taxCategoryCode,
    amount: nihoAppSignedYen(movement),
    documentIds,
    bookingStatus: booking?.status ?? null,
  };
}

export type NihoAppSalesBucket = Pick<
  NihoAppSalesDetail,
  "categoryKey" | "categoryName" | "taxCategoryCode" | "amount"
>;

function bucketKey(row: NihoAppSalesBucket): string {
  return JSON.stringify([row.categoryKey, row.taxCategoryCode]);
}

export function sumNihoAppSales(rows: readonly NihoAppSalesBucket[]): NihoAppSalesBucket[] {
  const buckets = new Map<string, NihoAppSalesBucket>();
  for (const row of rows) {
    const { categoryKey, categoryName, taxCategoryCode, amount } = row;
    const key = bucketKey(row);
    const stored = buckets.get(key);
    buckets.set(key, {
      categoryKey,
      categoryName: categoryName ?? stored?.categoryName ?? null,
      taxCategoryCode,
      amount: amount + (stored?.amount ?? 0n),
    });
  }
  return [...buckets.values()].filter(({ amount }) => amount !== 0n);
}

export function nihoAppSalesCorrection(input: {
  originalDate: CalendarDate;
  years: readonly FiscalYearContext[];
  booked: readonly NihoAppSalesBucket[];
  current: readonly NihoAppSalesBucket[];
}) {
  const years = [...input.years].sort((a, b) => a.startDate.localeCompare(b.startDate));
  for (const year of years) {
    if (year.endDate < input.originalDate || year.status !== "open") continue;
    const first = firstOpenDate(year);
    if (!first) continue;
    if (first <= input.originalDate) {
      return {
        kind: "replace",
        date: input.originalDate,
        buckets: sumNihoAppSales(input.current),
      } as const;
    }
    return {
      kind: "difference",
      date: first,
      buckets: sumNihoAppSales([
        ...input.booked.map((row) => ({ ...row, amount: -row.amount })),
        ...input.current,
      ]),
    } as const;
  }
  return null;
}

type ClassifiedBucket = NihoAppSalesBucket & {
  accountId: string;
  taxCategoryCode: string;
  segmentId: string;
};

/** A sale and its refund both use sales tax. Keep their tax directions when the net changes sign. */
export function buildNihoAppSalesEntry(
  input: {
    walletId: string;
    sourceId: string;
    txnDate: CalendarDate;
    description: string;
    buckets: readonly ClassifiedBucket[];
  },
  context: SimpleEntryContext,
): JournalEntryInput {
  const lines: JournalLineInput[] = [];
  for (const sign of [1n, -1n]) {
    const buckets = input.buckets.filter((bucket) => bucket.amount * sign > 0n);
    if (!buckets.length) continue;
    const entry = buildStatementEntry(
      {
        ...input,
        amount: buckets.reduce((total, bucket) => total + bucket.amount, 0n),
        salesRefund: sign < 0n,
        partnerId: null,
        lines: buckets.map((bucket) => ({
          ...bucket,
          amount: abs(bucket.amount),
          partnerId: null,
          description: bucket.categoryName,
        })),
      },
      context,
    );
    lines.push(...entry.lines);
  }
  if (lines.length === 0) throw new SettingsError("仕訳する売上の差額がありません");

  // Wallet lines have no tax. Net them into the single real change to the wallet balance.
  const wallet = context.wallets.get(input.walletId)!;
  const walletLines = lines.filter(
    (line) => line.accountId === wallet.accountId && line.subAccountId === wallet.subAccountId,
  );
  const change = walletLines.reduce(
    (total, line) => total + (line.side === "debit" ? line.amount : -line.amount),
    0n,
  );
  const accounts = lines.filter((line) => !walletLines.includes(line));
  const [walletLine] = walletLines;
  if (change !== 0n && walletLine)
    accounts.unshift({
      ...walletLine,
      amount: abs(change),
      side: change > 0n ? "debit" : "credit",
    });
  return {
    entryDate: input.txnDate,
    description: input.description,
    kind: "normal",
    sourceKind: "wallet_txn",
    sourceId: input.sourceId,
    lines: accounts,
  };
}

export function hasProvisionalNihoAppSales(
  details: readonly Pick<
    NihoAppSalesDetail,
    "recordId" | "correctsRecordId" | "amount" | "bookingStatus"
  >[],
): boolean {
  const amounts = new Map<string, bigint>();
  for (const item of details) {
    if (item.bookingStatus === "final") continue;
    if (item.bookingStatus !== "provisional") return true;
    const key = item.correctsRecordId ?? item.recordId;
    amounts.set(key, (amounts.get(key) ?? 0n) + item.amount);
  }
  return [...amounts.values()].some((amount) => amount !== 0n);
}

export function nihoAppSettlementFee(input: {
  method: NihoAppSalesMethod;
  details: readonly NihoAppSalesDetail[];
  /** Bank entries already posted as transfers and allocated to this particular group. */
  deposits: readonly { id: string; amount: bigint }[];
  settlementComplete: boolean;
}): bigint | null {
  if (
    input.method === "cash" ||
    !input.settlementComplete ||
    !input.details.length ||
    !input.deposits.length
  )
    return null;
  if (
    input.method !== "paypay" &&
    (hasProvisionalNihoAppSales(input.details) ||
      !input.details.some((detail) => detail.bookingStatus === "final"))
  )
    return null;
  const seen = new Set<string>();
  let paid = 0n;
  for (const deposit of input.deposits) {
    if (deposit.amount <= 0n || seen.has(deposit.id)) return null;
    seen.add(deposit.id);
    paid += deposit.amount;
  }
  const gross = input.details.reduce((total, detail) => total + detail.amount, 0n);
  return gross > paid ? gross - paid : null;
}
