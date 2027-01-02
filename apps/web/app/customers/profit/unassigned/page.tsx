import { redirect } from "next/navigation";
import { loadDocumentDeal, searchDealTargets } from "@niho-finance/db";
import { addMonthsClamped, isCalendarDate } from "@niho-finance/ledger";
import { loadCompanyFeatures } from "@/lib/data";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../../data";
import { customerUrl, type Query } from "../../view";
import { CustomerHeader } from "../../header";
import { UnassignedList } from "./list";

export const metadata = { title: "案件なしの記録" };
export default async function UnassignedPage({ searchParams }: Query) {
  await requirePageRole("dealProfit");
  const { prisma, context } = await customerData();
  if (!context.profit) redirect("/customers/deals");
  const { invoicing, books, payables } = await loadCompanyFeatures();
  if (!invoicing && !books && !payables) redirect("/customers/deals");
  const query = await searchParams;
  const side = query.side === "cost" ? "cost" : "sales";
  const from =
    query.from && isCalendarDate(query.from)
      ? query.from
      : addMonthsClamped(context.today, -2).slice(0, 7) + "-01";
  const to = query.to && isCalendarDate(query.to) ? query.to : context.today;
  const q = typeof query.q === "string" ? query.q.slice(0, 100) : "";
  const includeOther = side === "cost" && query.includeOther === "1";
  const kind = query.kind;
  const cursor =
    query.date &&
    isCalendarDate(query.date) &&
    query.id &&
    query.id.length <= 64 &&
    (kind === "invoice" || kind === "journal" || kind === "recurring")
      ? ({ date: query.date, id: query.id, kind } as const)
      : undefined;
  const filter = { side, from, to, q, includeOther } as const;
  const [result, deal] = await Promise.all([
    searchDealTargets(prisma, undefined, { ...filter, ...(cursor && { cursor }) }),
    loadDocumentDeal(prisma, { orders: true }),
  ]);
  const last = result.rows.at(-1);
  const next =
    result.more && last
      ? customerUrl("/customers/profit/unassigned", {
          side,
          from,
          to,
          q,
          includeOther: includeOther ? "1" : "",
          date: last.date,
          kind: last.kind,
          id: last.id,
        })
      : "";
  return (
    <>
      <CustomerHeader current="deals" context={context} actions={<></>} />
      <UnassignedList
        key={JSON.stringify(query)}
        rows={result.rows}
        deal={deal}
        filter={filter}
        next={next}
      />
    </>
  );
}
