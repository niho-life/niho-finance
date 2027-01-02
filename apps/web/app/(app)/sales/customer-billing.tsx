"use client";
import Link from "next/link";
import type { CustomerBilling } from "@niho-finance/db";
import type { Feature, BillingControlsProps } from "@/features/types";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { salesHref } from "@/lib/sales-query";
import { statusLabel } from "@/lib/sales-status";
type Totals = CustomerBilling["totals"];
type Row = CustomerBilling["rows"][number];

export function BillingHeadline({ totals }: { totals: Totals }) {
  if (!totals.unpaid) return null;
  return (
    <Link
      href="#customer-billing"
      className="inline-flex min-h-11 items-center flex-wrap gap-x-1 text-primary-ink"
    >
      未入金 {yen(totals.unpaid)} 円
      {totals.overdue > 0n && (
        <span className="text-danger">（期日超過 {yen(totals.overdue)} 円）</span>
      )}
    </Link>
  );
}

export function BillingAmounts({ totals }: { totals: Totals }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 [overflow-wrap:anywhere]">
      <div>
        <dt className="text-sm text-muted">未入金</dt>
        <dd className="num font-bold">{yen(totals.unpaid)} 円</dd>
        {totals.overdue > 0n && (
          <dd className="text-sm text-danger">
            期日超過 <span className="num whitespace-nowrap">{yen(totals.overdue)} 円</span>
          </dd>
        )}
      </div>
      <div>
        <dt className="text-sm text-muted">未請求</dt>
        <dd className="num font-bold">
          {totals.unbilled === null ? "—" : yen(totals.unbilled) + " 円"}
        </dd>
      </div>
      <div>
        <dt className="text-sm text-muted">請求済み</dt>
        <dd className="num font-bold">{yen(totals.billed)} 円</dd>
      </div>
      <div>
        <dt className="text-sm text-muted">入金済み</dt>
        <dd className="num font-bold">{yen(totals.paid)} 円</dd>
      </div>
    </dl>
  );
}

export function BillingStatus({
  row,
  today,
  showBalance,
}: {
  row: Row;
  today: CustomerBilling["today"];
  showBalance?: boolean;
}) {
  return (
    <span className="flex flex-wrap gap-x-2 text-sm text-muted">
      {row.dueDate && row.queue !== "paid" && <span>支払期限 {formatDate(row.dueDate)}</span>}
      <span className={row.queue === "overdue" ? "text-danger" : undefined}>
        {statusLabel({ ...row, amount: row.balance }, today)}
      </span>
      {row.unsent && row.balance === row.total && <span>未送付</span>}
      {row.queue === "paid" && row.paidOn && <span>入金日 {formatDate(row.paidOn)}</span>}
      {showBalance
        ? row.status !== "draft" && <span>残高 {yen(row.balance)} 円</span>
        : row.balance > 0n && row.balance < row.total && <span>請求額 {yen(row.total)} 円</span>}
    </span>
  );
}
function priority(row: Row) {
  if (row.queue === "overdue") return 0;
  if (row.queue === "receivable") return 1;
  return row.queue === "paid" ? 3 : 2;
}
function visibleRows(rows: Row[]) {
  const sorted = [...rows].sort((a, b) => {
    const group = priority(a) - priority(b);
    if (group) return group;
    if (priority(a) < 2)
      return (
        (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
        b.issueDate.localeCompare(a.issueDate)
      );
    return (
      (b.paidOn ?? b.issueDate).localeCompare(a.paidOn ?? a.issueDate) || b.id.localeCompare(a.id)
    );
  });
  const firstPaid = sorted.findIndex((r) => r.queue === "paid");
  const limit = firstPaid < 0 ? sorted.length : firstPaid + 3;
  return { rows: sorted.slice(0, limit), more: sorted.length > limit };
}
function rowHref(row: Row) {
  if (row.type === "manual") return "/receivables/manual/" + row.id;
  return "/invoices/" + row.id + (row.status === "draft" && !row.approvalPending ? "/edit" : "");
}

const rowClass = "grid min-h-11 min-w-0 gap-1 border-t border-border py-3 hover:text-primary-ink";
function Heading({ title, amount }: { title: string; amount: bigint | null }) {
  return (
    <span className="flex justify-between gap-x-3">
      <span className="min-w-0 font-bold">{title}</span>
      <span className="num shrink-0 whitespace-nowrap">{yen(amount)} 円</span>
    </span>
  );
}

function Invoice({ row, today }: { row: Row; today: CustomerBilling["today"] }) {
  const names = [...row.deals, ...(row.showRecipient ? [row.partnerName] : [])];
  return (
    <Link href={rowHref(row)} className={rowClass}>
      <Heading
        title={[row.number, row.title].filter(Boolean).join(" ") || "請求書"}
        amount={row.balance > 0n ? row.balance : row.total}
      />
      {names.length > 0 && <span className="text-sm text-muted">{names.join("・")}</span>}
      <BillingStatus row={row} today={today} />
    </Link>
  );
}

export function BillingSection({
  data,
  selected,
  PartnerPicker,
  Controls,
}: {
  data: CustomerBilling;
  selected: string;
  PartnerPicker: Feature["PartnerPicker"];
  Controls: React.ComponentType<BillingControlsProps>;
}) {
  const { partnerId, recurring, totals, today, unbilled } = data;
  const { rows, more } = visibleRows(data.rows);
  const recipient = partnerId ?? data.rows.find((r) => r.queue === "paid")?.partnerId;
  const empty = !rows.length && !recurring.length && totals.unbilled === null;
  return (
    <section
      id="customer-billing"
      className="grid min-w-0 gap-3 scroll-mt-16 [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">請求と入金（税込）</h2>
        <Controls data={data} selected={selected} PartnerPicker={PartnerPicker} />
      </div>
      {empty ? <p className="text-muted">請求はありません</p> : <BillingAmounts totals={totals} />}
      {rows
        .filter((row) => priority(row) < 2)
        .map((row) => (
          <Invoice key={row.id} row={row} today={today} />
        ))}
      {unbilled.map((deal) => (
        <Link key={deal.id} href={"/customers/deals/" + deal.id} className={rowClass}>
          <Heading title={deal.title} amount={deal.amount} />
          <span className="text-sm text-muted">未請求</span>
        </Link>
      ))}
      {rows
        .filter((row) => priority(row) >= 2)
        .map((row) => (
          <Invoice key={row.id} row={row} today={today} />
        ))}
      {more && (
        <Link
          className="inline-flex min-h-11 items-center text-primary-ink"
          href={salesHref({ type: "invoice", queue: "all", period: "all", partner: recipient })}
        >
          すべての請求書
        </Link>
      )}
      {recurring.map((row) => (
        <Link key={row.id} className={rowClass} href={"/invoices/recurring/" + row.id}>
          <Heading title={row.name} amount={row.total} />
          <span className="text-sm text-muted">
            定期請求 {row.scheduleLabel}・次回 {formatDate(row.nextDate)}
          </span>
        </Link>
      ))}
    </section>
  );
}
