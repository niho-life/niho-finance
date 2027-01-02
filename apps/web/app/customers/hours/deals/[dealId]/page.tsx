import { loadDealHours } from "@niho-finance/db";
import { formatHours, type CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay as yen, formatMonth } from "@/lib/format";
import { customerData } from "../../../data";
import { CustomerHeader } from "../../../header";

export const metadata = { title: "案件の工数" };
export default async function DealHoursPage({ params }: { params: Promise<{ dealId: string }> }) {
  await requirePageRole("hours");
  if (!(await loadCompanyFeatures()).hours) redirect("/customers");
  const { prisma, context } = await customerData();
  const { dealId } = await params;
  const data = await loadDealHours(prisma, dealId, { actor: (await selfServiceIdentity()).email });
  if (!data) notFound();
  const { deal, months } = data;
  const figures = [
    ["時間", formatHours(data.minutes)],
    ["予定の工数", deal.plannedMinutes === null ? "—" : formatHours(deal.plannedMinutes)],
    ["人件費（円）", data.missing && data.cost === 0n ? "—" : yen(data.cost)],
  ];
  return (
    <>
      <CustomerHeader current="hours" context={context} />
      <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap gap-2">
          <ButtonLink className="min-h-11" href="/customers/hours?by=deal&unit=day">
            一覧に戻る
          </ButtonLink>
          {context.profit && (
            <ButtonLink className="min-h-11" href={context.profit.prefix + deal.id}>
              収支を開く
            </ButtonLink>
          )}
        </div>
        <div>
          <h2 className="font-bold">{deal.title}</h2>
          <p className="text-sm text-muted">{deal.customerName}</p>
        </div>
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {figures.map(([label, value]) => (
            <div key={label}>
              <dt className="whitespace-nowrap text-sm text-muted">{label}</dt>
              <dd className="whitespace-nowrap font-bold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {data.missing && <p>時間単価がありません。人件費に入っていない月があります</p>}
        {months.map((m) => (
          <section key={m.month} className="border-t border-border py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <h3 className="whitespace-nowrap font-bold">
                {formatMonth((m.month + "-01") as CalendarDate)}
              </h3>
              <span className="whitespace-nowrap tabular-nums">
                {formatHours(m.minutes)}・
                {m.cost === null ? "時間単価がありません" : yen(m.cost) + " 円"}
              </span>
            </div>
            {m.people.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3">
                <Link
                  className="inline-flex min-h-11 min-w-0 items-center text-primary-ink"
                  href={"/customers/hours/" + p.id + "?month=" + m.month}
                >
                  {p.name}
                </Link>
                <span className="whitespace-nowrap tabular-nums">{formatHours(p.minutes)}</span>
              </div>
            ))}
          </section>
        ))}
        {!months.length && <p>記録がありません</p>}
      </div>
    </>
  );
}
