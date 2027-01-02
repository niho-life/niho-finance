import { features } from "@/features";
import { getCompany } from "@niho-finance/db";
import { currentUser } from "@/lib/authz";
import { loadBranding } from "@/lib/branding";
import { BrandingForm } from "./branding-form";
import { CompanyDetails } from "./company-details";
import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { SettingsNavigation } from "@/components/settings/settings-form";
import { db, loadCompanyFeatures } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { saveCompanyAction } from "../features/actions";
import { readUpdateStatus } from "@/lib/update-status";
import { Version } from "./version";
export const metadata = { title: "会社情報" };
export default async function CompanySettingsPage() {
  const [company, user] = await Promise.all([getCompany(await db()), currentUser()]);
  const { invoicing } = await loadCompanyFeatures();
  const branding =
    user.state !== "unregistered" && user.role === "owner" && company ? await loadBranding() : null;
  const display = branding && <BrandingForm initial={branding} />;
  const Settings = features.find((feature) => feature.CompanySettings)?.CompanySettings;
  const version = <Version status={await readUpdateStatus()} />;
  if (Settings)
    return (
      <SettingsNavigation>
        <Settings />
        {display}
        {version}
      </SettingsNavigation>
    );
  if (user.state === "unregistered" || user.role !== "owner")
    return (
      <>
        <PageHeader title="会社情報" back={{ href: "/settings", label: "設定" }} />
        <section className="rounded-card border border-border bg-surface px-5 py-5">
          <CompanyDetails company={company} />
        </section>
        {version}
      </>
    );
  const initial = toCompanyFormValues(company);
  return (
    <SettingsNavigation>
      <PageHeader title="会社情報" back={{ href: "/settings", label: "設定" }} />
      <section className="rounded-card border border-border bg-surface px-5 py-5">
        <CompanyForm
          action={saveCompanyAction}
          initial={initial}
          buildingName={invoicing ? (company?.invoiceBuildingName ?? "") : undefined}
          books={false}
          accounting={false}
          locked={false}
          allowFoundingEdit={false}
          submitLabel="保存"
          showRegisteredOn
          savedMessage="会社情報を保存しました"
        />
        {display}
      </section>
      {version}
    </SettingsNavigation>
  );
}
