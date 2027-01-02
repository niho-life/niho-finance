import { aiConnections, aiSettings, getPrismaClient } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { aiAreaNames } from "@/lib/ai-areas";
import { loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { AiSettingsForm } from "./ai-settings-form";
import { ConnectionList } from "./connection-list";

export const metadata = { title: "AI との連携" };

/** 設定 › AI との連携 (45-ai §2): what may be read, by whom, and the connections. 管理者 only. */
export default async function AiSettingsPage() {
  await requirePageRole("owner");
  if (!(await loadCompanyFeatures()).ai) redirect("/settings/features");
  const db = getPrismaClient();
  const [settings, connections] = await Promise.all([
    aiSettings(db),
    aiConnections(db, await selfServiceIdentity("ai"), { all: true }),
  ]);
  return (
    <>
      <PageHeader title="AI との連携" back={{ href: "/settings", label: "設定" }} />
      <div className="flex max-w-xl flex-col gap-10">
        {settings.reason ? (
          <p role="alert" className="text-sm font-bold text-danger">
            {settings.reason}
          </p>
        ) : null}
        <AiSettingsForm
          available={settings.available}
          areas={settings.areas}
          customersConfirmed={settings.customersConfirmedAt !== null}
          users={settings.users.map(({ id, name, email, aiAccess }) => ({
            id,
            name: name ?? email,
            email: name ? email : null,
            aiAccess,
          }))}
        />
        <ConnectionList
          connections={connections.map(({ id, user, client, areas, lastUsedAt }) => ({
            id,
            client,
            user: user.name ?? user.email,
            areas: aiAreaNames(areas),
            lastUsedAt: lastUsedAt && formatDateTime(lastUsedAt),
          }))}
        />
      </div>
    </>
  );
}
