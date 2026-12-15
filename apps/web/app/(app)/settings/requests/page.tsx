import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { PreapprovalForm } from "./preapproval-form";

export const metadata = { title: "申請の設定" };

export default async function RequestSettingsPage() {
  const [features, user] = await Promise.all([loadCompanyFeatures(), currentUser()]);
  return (
    <>
      <PageHeader title="申請" back={{ href: "/settings", label: "設定" }} />
      <PreapprovalForm
        enabled={features.preapproval}
        canEdit={user.state === "registered" && user.role === "owner"}
      />
    </>
  );
}
