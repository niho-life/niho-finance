import {
  availableCompanyFeatures,
  getCompany,
  listFiscalYears,
  type PrismaClient,
} from "@niho-finance/db";
import { isFoundingYear } from "@niho-finance/ledger";
import { CompanyForm } from "@/components/settings/company-form";
import { toCompanyFormValues } from "@/lib/form-values";
import { saveCompanyStepAction } from "@/app/(app)/settings/features/actions";
export async function CompanyStep({
  prisma,
  accounting = true,
}: {
  prisma: PrismaClient;
  accounting?: boolean;
}) {
  const company = await getCompany(prisma);
  const fiscalYears = accounting ? await listFiscalYears(prisma) : [];
  return (
    <CompanyForm
      action={saveCompanyStepAction}
      chooseBooks={!company && availableCompanyFeatures().some(({ key }) => key === "books")}
      initial={toCompanyFormValues(company)}
      locked={fiscalYears.length > 0}
      allowFoundingEdit={
        !!company && !!fiscalYears[0] && !isFoundingYear(fiscalYears[0], company.foundedOn)
      }
      accounting={accounting}
      submitLabel={accounting ? "次へ" : "登録"}
      showRegisteredOn={false}
    />
  );
}
