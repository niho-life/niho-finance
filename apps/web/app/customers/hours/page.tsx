import { loadHoursMonth } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { customerData } from "../data";
import { buttonClass } from "@/components/ui/button";
import { CustomerHeader } from "../header";
import type { Query } from "../view";
import { HoursList } from "./list";

export const metadata = { title: "工数" };
export default async function HoursPage({ searchParams }: Query) {
  await requirePageRole("hours");
  if (!(await loadCompanyFeatures()).hours) redirect("/customers");
  const { prisma, context } = await customerData();
  const { month, view, all } = await searchParams;
  const data = await loadHoursMonth(
    prisma,
    month && isCalendarDate(month + "-01") ? month : context.today.slice(0, 7),
    { actor: (await selfServiceIdentity()).email },
  );
  return (
    <>
      <CustomerHeader
        current="hours"
        context={context}
        actions={
          <a className={buttonClass()} href={"/customers/hours/export?month=" + data.month}>
            CSV を書き出す
          </a>
        }
      />
      <HoursList data={data} view={view === "deal" ? "deal" : "person"} all={all === "1"} />
    </>
  );
}
