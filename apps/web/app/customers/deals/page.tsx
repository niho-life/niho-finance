import Link from "next/link";
import { listDeals, listDealStages, listDealCustomers } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { Button, ButtonLink } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { customerData } from "../data";
import { cookies } from "next/headers";
import { features } from "@/features";
import { routeOwner } from "@/lib/feature-route";
import { ViewSwitch } from "./view-switch";
import { CustomerHeader } from "../header";
import { HandlerField, Options } from "../fields";
import { DealEditor, StageSelect } from "../deal-editor";
import { AddTask } from "../task";
import {
  customerUrl,
  day,
  dealMonth,
  dueColor,
  handlerName,
  pageNumber,
  totals,
  type Query,
} from "../view";

export const metadata = { title: "案件" };
export default async function DealsPage({ searchParams }: Query) {
  await requirePageRole("customers");
  const { prisma, context } = await customerData();
  const query = await searchParams;
  const kind =
    query.kind === "hold" || query.kind === "won" || query.kind === "lost" ? query.kind : "open";
  const closedMonth = dealMonth(kind, query.closedMonth, context.today);
  const assigneeId = query.assigneeId ?? "";
  const limit = Math.max(50, pageNumber(query.limit));
  const DealList = context.profit && routeOwner("customers/profit", features)?.dealProfit?.DealList;
  if (DealList && (query.view ?? (await cookies()).get("dealView")?.value) !== "stage") {
    return <DealList query={query} />;
  }
  const [stages, customers] = await Promise.all([
    listDealStages(prisma),
    listDealCustomers(prisma),
  ]);
  const actions = <DealEditor context={context} stages={stages} customers={customers} />;
  const columns = await listDeals(prisma, { kind, assigneeId, closedMonth, limit });
  return (
    <>
      <CustomerHeader current="deals" context={context} actions={actions} />
      {DealList && (
        <div className="mb-4">
          <ViewSwitch view="stage" assigneeId={assigneeId} />
        </div>
      )}
      <form className="mb-5 flex flex-wrap items-end gap-3" method="get">
        {DealList && <input type="hidden" name="view" value="stage" />}
        <FormField label="状況" htmlFor="kind">
          <AutoSubmitSelect id="kind" name="kind" defaultValue={kind}>
            <Options labels={context.states} />
          </AutoSubmitSelect>
        </FormField>
        <HandlerField context={context} filter={assigneeId} />
        {closedMonth && (
          <FormField label="決まった月" htmlFor="month">
            <Input id="month" name="closedMonth" type="month" defaultValue={closedMonth} />
          </FormField>
        )}
        <Button type="submit" size="sm">
          絞り込む
        </Button>
      </form>
      <div className="grid min-w-0 gap-4 md:flex md:overflow-x-auto md:pb-3">
        {columns.map((column) => (
          <section key={column.stage.id} className="min-w-0 md:w-72 md:shrink-0">
            <h2 className="font-bold">{column.stage.name}</h2>
            <p className="mb-3 text-sm num">{totals(column)}</p>
            {column.deals.map((deal) => (
              <article
                key={deal.id}
                className="mb-3 grid min-w-0 gap-2 rounded-card border border-border bg-surface p-3 text-sm"
              >
                <Link
                  className="flex min-h-11 items-center text-base font-bold text-primary-ink"
                  href={
                    DealList
                      ? context.profit!.prefix + deal.id
                      : customerUrl("/customers/" + deal.customerId, { deal: deal.id })
                  }
                >
                  {deal.title}
                </Link>
                <span>{deal.customer.name}</span>
                <span className="num">
                  {deal.amount === null ? "金額未定" : formatYenDisplay(deal.amount)}
                </span>
                {deal.expectedOn && <span>受注予定日 {formatDate(day(deal.expectedOn))}</span>}
                <span className="text-muted">担当 {handlerName(deal.assignee)}</span>
                {!deal.customer.erasedAt &&
                  (deal.nextTask ? (
                    <span className={dueColor(day(deal.nextTask.dueOn), context.today)}>
                      次の予定 {formatDate(day(deal.nextTask.dueOn))} {deal.nextTask.content}
                    </span>
                  ) : (
                    <AddTask
                      context={context}
                      target={{ ...deal, dealId: deal.id }}
                      label="予定なし"
                    />
                  ))}
                {!deal.customer.erasedAt && (
                  <StageSelect context={context} stages={stages} deal={deal} compact />
                )}
              </article>
            ))}
            {column.count > limit && (
              <ButtonLink
                href={customerUrl("/customers/deals", {
                  view: DealList ? "stage" : undefined,
                  kind,
                  assigneeId,
                  closedMonth,
                  limit: limit + 50,
                })}
              >
                さらに表示
              </ButtonLink>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
