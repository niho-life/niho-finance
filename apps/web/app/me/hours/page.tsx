import { loadHoursCalendar, todayInJapan } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { Calendar } from "./calendar";

export const metadata = { title: "工数" };
export default async function HoursPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; user?: string; view?: string }>;
}) {
  await requirePageRole("employee");
  if (!(await loadCompanyFeatures()).hours) redirect("/me");
  const { date, user, view } = await searchParams;
  if (user) await requirePageRole("owner");
  const data = await loadHoursCalendar(
    await db(),
    {
      date: isCalendarDate(date) ? date : todayInJapan(),
      view: (view ?? (await cookies()).get("hours-view")?.value) === "month" ? "month" : "week",
    },
    { actor: (await selfServiceIdentity()).email },
    user,
  );
  return <Calendar key={data.view + data.date + ":" + user} data={data} />;
}
