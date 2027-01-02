import { listContracts, todayInJapan } from "@niho-finance/db";
import Link from "next/link";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";

/** 取引先の契約 (40-library §12.4): only what the reader may open, and nothing when there is none. */
export async function PartnerContracts({ partnerId }: { partnerId: string }) {
  const user = await selfServiceIdentity();
  const rows = await listContracts(await db(), user, { partnerId }, todayInJapan());
  if (!rows.length) return null;
  return (
    <section aria-labelledby="partner-contracts" className="min-w-0">
      <h2 id="partner-contracts" className="font-bold">
        契約
      </h2>
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.id}>
            <Link
              href={row.href}
              className="flex min-h-12 items-center gap-3 py-2 text-sm hover:text-primary-ink"
            >
              <span className="min-w-0 flex-1">
                <span className="block break-words font-bold">{row.title}</span>
                <span className="num block text-[12px] text-muted">
                  {row.periodEnd ? `${formatDate(row.periodEnd)} まで` : "終わりの定めなし"}
                </span>
              </span>
              <span
                className={`shrink-0 text-[12px] ${row.state === "review" ? "font-bold text-warn" : "text-muted"}`}
              >
                {row.stateLabel}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
