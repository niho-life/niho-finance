import { features } from "@/features";
import { loadCompanyFeatures } from "@/lib/data";
import { notFound } from "next/navigation";
import {
  getCustomer,
  canReadBillingCustomer,
  listCustomerHistory,
  listDealStages,
  listDeletedDeals,
} from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../data";
import { selectDeal, type Query } from "../view";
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
  const [customer, stages, removed] = await Promise.all([
    getCustomer(prisma, id),
    listDealStages(prisma),
    context.owner ? listDeletedDeals(prisma, id) : [],
  ]);
  if (!customer) notFound();
  const view = features.find((f) => f.billingView);
  const billing =
    context.profit &&
    canReadBillingCustomer(customer) &&
    view?.billingView &&
    (await loadCompanyFeatures()).invoicing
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
      task={task}
      stages={stages}
      history={history}
      kind={kind}
      removed={removed}
    />
  );
}
