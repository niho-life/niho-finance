import { listDealStages } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { PageHeader } from "@/components/ui/page-header";
import { customerData } from "../data";
import { StageSettings } from "./settings";

export const metadata = { title: "案件のフェーズ" };
export default async function StagesPage() {
  await requirePageRole("owner");
  const { prisma, context } = await customerData();
  return (
    <>
      <PageHeader title="案件のフェーズ" back={{ href: "/settings", label: "設定" }} />
      <StageSettings stages={await listDealStages(prisma, true)} context={context} />
    </>
  );
}
