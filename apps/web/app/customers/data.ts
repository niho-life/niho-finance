import { cache } from "react";
import { features as registry } from "@/features";
import { routeOwner } from "@/lib/feature-route";
import { redirect } from "next/navigation";
import { db, loadCompanyFeatures } from "@/lib/data";
import { selfServiceIdentity } from "@/lib/authz";
import {
  listCustomerHandlers,
  type listDealStages,
  todayInJapan,
  userDisplayName,
  CUSTOMER_KIND_LABELS,
  CUSTOMER_RECORD_KIND_LABELS,
  DEAL_LOSS_REASON_LABELS,
  DEAL_STAGE_KIND_LABELS,
} from "@niho-finance/db";

export const customerData = cache(async function customerData() {
  const enabled = await loadCompanyFeatures();
  if (!enabled.customers) redirect("/");
  const [prisma, user] = await Promise.all([db(), selfServiceIdentity()]);
  const handlers = await listCustomerHandlers(prisma);
  const profit = routeOwner("customers/profit", registry)?.dealProfit;
  return {
    prisma,
    context: {
      tabs: registry.flatMap(({ customerTab: t }) =>
        t?.visible(enabled[t.feature], user) ? [{ key: t.key, label: t.label, href: t.href }] : [],
      ),
      profit: profit?.visible(enabled.dealProfit, user) ? { prefix: profit.prefix } : null,
      userId: user.id,
      owner: user.role === "owner",
      today: todayInJapan(),
      handlers: handlers.map((h) => ({ id: h.id, name: userDisplayName(h) })),
      kinds: CUSTOMER_KIND_LABELS,
      records: CUSTOMER_RECORD_KIND_LABELS,
      reasons: DEAL_LOSS_REASON_LABELS,
      states: DEAL_STAGE_KIND_LABELS,
    },
  };
});
export type Context = Awaited<ReturnType<typeof customerData>>["context"];
export type Stage = Awaited<ReturnType<typeof listDealStages>>[number];
export type Handler = { id: string; name: string | null; email: string };
