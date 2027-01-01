import { loadHoursSettings } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { customerData } from "../../data";
import { CustomerHeader } from "../../header";
import { Settings } from "./settings";

export const metadata = { title: "工数設定" };
export default async function SettingsPage() {
  await requirePageRole("hours");
  if (!(await loadCompanyFeatures()).hours) redirect("/customers");
  const { prisma, context } = await customerData();
  const settings = await loadHoursSettings(prisma, { actor: (await selfServiceIdentity()).email });
  return (
    <>
      <CustomerHeader current="hours" context={context} />
      <Settings data={settings} />
    </>
  );
}
