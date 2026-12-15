import { getPreapprovalSettings } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { PreapprovalForm } from "./preapproval-form";

export const metadata = { title: "申請の設定" };

export default async function RequestSettingsPage() {
  const [settings, user] = await Promise.all([getPreapprovalSettings(await db()), currentUser()]);
  return (
    <>
      <PageHeader title="申請" back={{ href: "/settings", label: "設定" }} />
      <PreapprovalForm
        enabled={settings.enabled}
        threshold={settings.threshold?.toString() ?? ""}
        canEdit={user.state === "registered" && user.role === "owner"}
      />
    </>
  );
}
