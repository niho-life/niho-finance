import { loadHoursWeek, todayInJapan } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { HoursEditor } from "./editor";

export const metadata = { title: "工数" };
export default async function HoursPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; user?: string }>;
}) {
  await requirePageRole("employee");
  if (!(await loadCompanyFeatures()).hours) redirect("/me");
  const { date, user } = await searchParams;
  if (user) await requirePageRole("owner");
  const data = await loadHoursWeek(
    await db(),
    isCalendarDate(date) ? date : todayInJapan(),
    { actor: (await selfServiceIdentity()).email },
    user,
  );
  return <HoursEditor key={data.date + ":" + user} data={data} />;
}
