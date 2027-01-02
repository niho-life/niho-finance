import { SCOPE_RESOURCES } from "../scopes";
import {
  getIntegration,
  INTEGRATION_KEY_LIMIT,
  webhookHistory,
  webhookNames,
} from "@niho-finance/db";
import { notFound, redirect } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { WebhookPanel } from "./webhook-panel";
import { IntegrationDetail } from "./integration-detail";

export const metadata = { title: "連携先" };

export default async function IntegrationPage({
  params,
}: PageProps<"/settings/integrations/[id]">) {
  await requirePageRole("owner");
  const features = await loadCompanyFeatures();
  if (!features.externalApi) redirect("/settings/features");
  const integration = await getIntegration(await db(), (await params).id);
  if (!integration) notFound();
  const history = await webhookHistory(await db(), integration.id);
  return (
    <>
      <IntegrationDetail
        integration={integration}
        resources={SCOPE_RESOURCES}
        keyLimit={INTEGRATION_KEY_LIMIT}
        keys={integration.keys.map((key) => ({
          id: key.id,
          prefix: key.prefix,
          createdAt: formatDateTime(key.createdAt),
          lastUsedAt: key.lastUsedAt && formatDateTime(key.lastUsedAt),
          revokedAt: key.revokedAt && formatDateTime(key.revokedAt),
        }))}
      />
      <WebhookPanel
        key={integration.id}
        id={integration.id}
        active={integration.isActive}
        names={webhookNames.filter((name) => features.customers || !/^(customer|deal)/.test(name))}
        endpoint={history.endpoint}
        stoppedCount={history.stoppedCount}
        rows={history.rows.map((row) => ({
          ...row,
          date: formatDateTime(row.attemptedAt ?? row.occurredAt),
        }))}
      />
    </>
  );
}
