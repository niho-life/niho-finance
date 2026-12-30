import { getWorkSettings, todayInJapan } from "@niho-finance/db";
import { monthSelection, type MonthQuery } from "@/components/attendance/month";
import { currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { redirect } from "next/navigation";

export async function attendanceData() {
  if (!(await loadCompanyFeatures()).attendance) redirect("/");
  const user = await currentUser();
  if (user.state === "unregistered") redirect("/forbidden?reason=unregistered");
  const actor = { id: user.id ?? "", role: user.role, email: user.email };
  const prisma = await db();
  const settings = await getWorkSettings(prisma, actor);
  return { actor, prisma, settings };
}

export async function attendanceMonth(searchParams: MonthQuery["searchParams"]) {
  const data = await attendanceData();
  const today = todayInJapan();
  const selection = monthSelection((await searchParams).month, today, data.settings.wageClosingDay);
  return { ...data, today, selection };
}
