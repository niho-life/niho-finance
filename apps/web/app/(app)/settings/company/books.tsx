import { LocalTaxForm } from "./local-tax-form";
import { loadFilingShareholders, type PrismaClient, type getCompany } from "@niho-finance/db";
import { FilingShareholdersForm } from "../../closing/_filing/filing-form";
import { FirstMonthGuideSetting } from "@/app/(app)/_components/first-month-guide-setting";

export async function companyBookSettings(
  prisma: PrismaClient,
  company: Awaited<ReturnType<typeof getCompany>>,
) {
  const shareholders = await loadFilingShareholders(prisma);
  return {
    localTax: company && <LocalTaxForm initial={company.localTax} />,
    filing: <FilingShareholdersForm shareholders={shareholders} />,
    guide: <FirstMonthGuideSetting />,
  };
}
