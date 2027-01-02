import { loadReceiptPending } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import {
  buildReceiptsReport,
  hasReceipts,
  percentageText,
  receiptPeriods,
  slashPeriod,
  type ReceiptRow,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import { reportHref } from "./query";

export async function loadReceipts(
  db: Parameters<typeof loadReceiptPending>[0],
  source: ReportSource,
  period: ReportPeriod,
  today: CalendarDate,
  compare: boolean,
) {
  const { current, previous } = receiptPeriods(source, period, today);
  const available = hasReceipts(source, period.fiscalYear);
  const prior = compare && available ? previous : null;
  const pending = await Promise.all([
    available ? loadReceiptPending(db, current) : [],
    prior ? loadReceiptPending(db, prior) : [],
  ]);
  const report = buildReceiptsReport(source, current, pending[0]);
  const before = prior ? buildReceiptsReport(source, prior, pending[1]) : null;
  const columns = [
    "受け取り先",
    "前からの残り",
    "売上",
    "返金・取消",
    ...(report.hasTransfer ? ["請求書から"] : []),
    "手数料",
    "入金",
    "その他",
    "残り",
  ];
  const rows =
    available && report.rows.length
      ? [...report.rows, report.total].map((r) => {
          const total = r === report.total;
          const previousRow = total
            ? before?.total
            : before?.rows.find(
                (p) =>
                  p.accountId === r.accountId &&
                  p.wallet?.id === r.wallet?.id &&
                  (r.accountId || p.label === r.label),
              );
          const balance = total || r.accountId;
          const denominator = r.sales + r.transfer - r.refunds;
          const rate =
            !r.unconfirmed && denominator > 0n ? percentageText(r.fees, denominator) : null;
          const fee = (item?: ReceiptRow) => (item?.unconfirmed ? "未確認" : (item?.fees ?? 0n));
          const cells = [
            r.label,
            balance ? r.opening : "—",
            r.sales,
            r.refunds,
            ...(report.hasTransfer ? [r.transfer] : []),
            total ? report.confirmedFees : fee(r),
            r.deposits,
            r.other,
            balance ? r.closing : "—",
          ];
          const details = columns.map((label, index) => {
            const priorValue = !before
              ? undefined
              : label === "売上"
                ? (previousRow?.sales ?? 0n)
                : label === "入金"
                  ? (previousRow?.deposits ?? 0n)
                  : label === "手数料"
                    ? total
                      ? before.confirmedFees
                      : fee(previousRow)
                    : undefined;
            const note =
              label === "手数料"
                ? r.unconfirmed
                  ? total
                    ? "未確認を除く"
                    : ""
                  : r.fees
                    ? (rate ?? "—")
                    : ""
                : "";
            return { label, value: cells[index]!, priorValue, note };
          });
          // The ledger of 売掛金 has no page without the wallets that share the account.
          const shared =
            !r.wallet && report.rows.some((o) => o.wallet && o.accountId === r.accountId);
          const href =
            r.accountId && !shared
              ? reportHref(
                  "ledger",
                  { ...current, preset: "custom" },
                  { account: r.accountId, sub: r.wallet?.subAccountId },
                )
              : undefined;
          const pendingHref =
            r.pendingCount && r.wallet
              ? "/actions/statements?" +
                new URLSearchParams({
                  wallet: r.wallet.id,
                  from: current.from,
                  to: current.to,
                }).toString()
              : undefined;
          return {
            key: r.wallet?.id ?? r.label,
            details,
            href,
            pendingHref,
            pendingLabel: pendingHref ? `未処理 ${r.pendingCount} 件` : "",
            total,
          };
        })
      : [];
  const check = [
    "売上 − 返金・取消",
    report.total.sales - report.total.refunds,
    "＝ 損益計算書の売上高",
    report.netSales,
    "＋ 消費税",
    report.salesTax,
  ] as const;
  return {
    current,
    previous,
    prior,
    columns,
    rows,
    check,
    priorLabel: prior ? slashPeriod(prior.from, prior.to) : "",
  };
}

export type ReceiptView = Awaited<ReturnType<typeof loadReceipts>>;
