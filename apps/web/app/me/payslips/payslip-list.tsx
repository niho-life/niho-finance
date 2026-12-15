import type { listOwnPayrollDeliveries } from "@niho-finance/db";
import Link from "next/link";
import { formatDateTime } from "@/lib/format";

export function PayslipList({
  rows,
  selected,
}: {
  rows: Awaited<ReturnType<typeof listOwnPayrollDeliveries>>["rows"];
  selected?: string;
}) {
  return (
    <nav aria-label="公開された明細">
      <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
        {rows.map(({ id, title, availableAt, seenAt }) => (
          <li key={id}>
            <Link
              href={`/me/payslips/${id}`}
              prefetch={false}
              aria-current={id === selected ? "page" : undefined}
              className="block space-y-1 px-4 py-3 hover:bg-surface-2 aria-[current=page]:bg-surface-2 aria-[current=page]:text-primary-ink"
            >
              <span className="block text-sm font-bold">{title}</span>
              <span className="block text-xs text-muted">
                {formatDateTime(availableAt)} 公開{seenAt ? "" : " · 未読"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
