import { features } from "@/features";
import { getCompany } from "@niho-finance/db";
import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { saveCompanyAction } from "../features/actions";
export const metadata = { title: "事業所" };
export default async function CompanySettingsPage() {
  const Settings = features.find((feature) => feature.CompanySettings)?.CompanySettings;
  if (Settings) return <Settings />;
  const initial = toCompanyFormValues(await getCompany(await db()));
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
      </section>
    </>
  );
}
