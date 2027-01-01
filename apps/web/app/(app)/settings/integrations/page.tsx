import { SCOPE_RESOURCES } from "@niho-finance/api";
import { listIntegrations } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { IntegrationList } from "./integration-list";

export const metadata = { title: "連携" };

/** 設定 › 連携 (27-platform §10): the systems that call the API. 管理者 only. */
export default async function IntegrationsPage() {
  await requirePageRole("owner");
  if (!(await loadCompanyFeatures()).externalApi) redirect("/settings/features");
  const rows = await listIntegrations(await db());
  return (
    <IntegrationList
      resources={SCOPE_RESOURCES}
      rows={rows.map(({ id, name, scopes, isActive, lastUsedAt }) => ({
        id,
        name,
        isActive,
        scopeCount: scopes.length,
        lastUsedAt: lastUsedAt && formatDateTime(lastUsedAt),
      }))}
    />
  );
}
