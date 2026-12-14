import { INVOICE_LIST_LIMIT, loadInvoiceHome, type Db } from "@niho-finance/db";
import { INVOICE_STATUS_LABELS } from "@niho-finance/ledger";
import Link from "next/link";
import { ActorError } from "@/lib/actor";
import { currentUser } from "@/lib/authz";
import { formatYenDisplay } from "@/lib/format";
import { CreateInvoiceMenu } from "../invoices/_components/create-invoice-menu";
import { documentName } from "../invoices/_components/list-query";
import { HomeCard } from "./card";

const STATE_LABELS = { draft: "下書き", unsent: "未送付", sent: "送付済み" } as const;

export async function HomeInvoicesCard({ prisma }: { prisma: Db }) {
  try {
    const user = await currentUser();
    if (user.state === "unregistered" || user.role === "viewer") return null;
  } catch (error) {
    if (error instanceof ActorError) return null;
    throw error;
  }

  const { counts, recent } = await loadInvoiceHome(prisma);
  return (
    <HomeCard
      id="home-invoices"
      title="請求・見積"
      controls={<CreateInvoiceMenu />}
      className="mb-3.5"
    >
      <nav
        className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]"
        aria-label="書類の一覧"
      >
        <Link
          href="/invoices"
          className="py-2 font-bold text-primary-ink underline underline-offset-4"
        >
          書類一覧を開く
        </Link>
        {counts
          .filter(({ status }) => status !== "unsent")
          .map(({ status, count }) => (
            <Link
              key={status}
              href={`/invoices?status=${status}`}
              className="py-2 text-muted hover:text-text"
            >
              {STATE_LABELS[status]}{" "}
              <span className="num">
                {Math.min(count, INVOICE_LIST_LIMIT).toLocaleString("ja-JP")} 件
                {count > INVOICE_LIST_LIMIT ? "以上" : ""}
              </span>
            </Link>
          ))}
      </nav>
      {recent.length > 0 ? (
        <ul className="mt-1 text-[13px]" aria-label="最近の書類">
          {recent.map((item) => (
            <li key={item.id} className="border-t border-border">
              <Link
                href={`/invoices/${item.id}`}
                className="flex min-h-11 items-center justify-between gap-2 py-2 hover:bg-surface-2"
              >
                <span className="min-w-0">
                  <span className="block truncate font-bold">
                    {item.title || documentName(item)}
                  </span>
                  <span className="block truncate text-[12px] text-muted">
                    {item.partnerName} · {INVOICE_STATUS_LABELS[item.status]}
                  </span>
                </span>
                <span className="num shrink-0">{formatYenDisplay(item.total)} 円</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </HomeCard>
  );
}
