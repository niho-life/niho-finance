import { features } from "@/features";
import { loadCompanyFeatures } from "@/lib/data";
import { PageHeader } from "@/components/ui/page-header";
import { formatDateTime, formatYenDisplay } from "@/lib/format";
import { ProfitLink } from "../profit-link";
import { handlerName, customerUrl } from "../view";
import { notFound, redirect } from "next/navigation";
import {
  getCustomer,
  mergedCustomerId,
  listCustomerHistory,
  listDealStages,
  listDeletedDeals,
} from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../data";
import { selectDeal, type Query } from "../view";
import { OwnDetail } from "@/lib/own/detail";
import { Detail } from "./detail";

export const metadata = { title: "顧客の詳細" };
export default async function CustomerPage({
  params,
  searchParams,
}: Query & { params: Promise<{ id: string }> }) {
  await requirePageRole("customers");
  const { prisma, context } = await customerData();
  const { id } = await params;
  const query = await searchParams;
  const erased = await prisma.customer.findFirst({
    where: { id, mergedIntoId: null, erasedAt: { not: null } },
    select: {
      erasedAt: true,
      erasedBy: { select: { name: true, email: true } },
      deals: {
        where: { deletedAt: null },
        select: { id: true, title: true, amount: true, stage: { select: { name: true } } },
      },
    },
  });
  if (erased?.erasedAt) {
    return (
      <>
        <PageHeader
          title="消去済みの顧客"
          meta={formatDateTime(erased.erasedAt) + " " + handlerName(erased.erasedBy)}
          back={{ href: "/customers/deals", label: "案件" }}
        />
        <h2 className="font-bold">案件</h2>
        {erased.deals.map((d) => (
          <article
            key={d.id}
            className="flex flex-wrap items-center gap-3 border-b border-border py-3"
          >
            <strong>{d.title}</strong>
            {d.stage.name} {d.amount === null ? "未定" : formatYenDisplay(d.amount)}
            <ProfitLink context={context} id={d.id} />
          </article>
        ))}
      </>
    );
  }
  const [customer, stages, removed] = await Promise.all([
    getCustomer(prisma, id),
    listDealStages(prisma),
    context.owner ? listDeletedDeals(prisma, id) : [],
  ]);
  if (!customer) {
    const target = await mergedCustomerId(prisma, id);
    if (target)
      redirect(customerUrl("/customers/" + target, { task: query.task, deal: query.deal }));
    notFound();
  }
  const view = features.find((f) => f.billingView);
  const billing =
    context.profit && view?.billingView && (await loadCompanyFeatures()).invoicing
      ? await features
          .find((f) => f.customerBilling)
          ?.customerBilling?.(prisma, id, view.billingView, view.PartnerPicker)
      : null;
  const task = customer.tasks.find((t) => t.id === query.task);
  const selected = selectDeal(customer.deals, query.deal, task?.dealId);
  const kind = query.kind === "record" || query.kind === "change" ? query.kind : "all";
  const only = customer.deals.find((d) => d.id === query.deal);
  const history = await listCustomerHistory(prisma, id, { kind, dealId: only?.id });
  return (
    <Detail
      key={id}
      context={context}
      billing={billing}
      customer={customer}
      selected={selected}
      only={only}
      ownCustomer={<OwnDetail on="customer" id={customer.id} />}
      ownDeal={only && !context.profit ? <OwnDetail on="deal" id={only.id} /> : null}
      task={task}
      stages={stages}
      history={history}
      kind={kind}
      removed={removed}
    />
  );
}
