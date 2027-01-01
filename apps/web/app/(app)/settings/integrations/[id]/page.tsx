import { SCOPE_RESOURCES } from "@niho-finance/api";
import { getIntegration, INTEGRATION_KEY_LIMIT } from "@niho-finance/db";
import { notFound, redirect } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { IntegrationDetail } from "./integration-detail";

export const metadata = { title: "連携先" };

export default async function IntegrationPage({
  params,
}: PageProps<"/settings/integrations/[id]">) {
  await requirePageRole("owner");
  if (!(await loadCompanyFeatures()).externalApi) redirect("/settings/features");
  const integration = await getIntegration(await db(), (await params).id);
  if (!integration) notFound();
  return (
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
  );
}
