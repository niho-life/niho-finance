import { features } from "@/features";
import { getCompany } from "@niho-finance/db";
import { currentUser } from "@/lib/authz";
import { loadBranding } from "@/lib/branding";
import { BrandingForm } from "./branding-form";
import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { saveCompanyAction } from "../features/actions";
export const metadata = { title: "事業所" };
export default async function CompanySettingsPage() {
  const [company, user] = await Promise.all([getCompany(await db()), currentUser()]);
  const branding =
    user.state !== "unregistered" && user.role === "owner" && company ? await loadBranding() : null;
  const display = branding && <BrandingForm key={JSON.stringify(branding)} initial={branding} />;
  const Settings = features.find((feature) => feature.CompanySettings)?.CompanySettings;
  if (Settings)
    return (
      <>
        <Settings />
        {display}
      </>
    );
  const initial = toCompanyFormValues(company);
  return (
    <>
      <PageHeader title="事業所" back={{ href: "/settings", label: "設定" }} />
      <section className="rounded-card border border-border bg-surface px-5 py-5">
        <CompanyForm
          key={JSON.stringify(initial)}
          action={saveCompanyAction}
          initial={initial}
          books={false}
          accounting={false}
          locked={false}
          allowFoundingEdit={false}
          submitLabel="保存"
          showRegisteredOn
          savedMessage="事業所を保存しました"
        />
        {display}
      </section>
    </>
  );
}
