import { listDirectoryEmployees, todayInJapan } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { currentUser, requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { WorkforceNavigation } from "@/components/attendance/workforce-header";
import { Directory } from "./directory";

export const metadata = { title: "従業員" };

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{ add?: string }>;
}) {
  await requirePageRole("accountant");
  const features = await loadCompanyFeatures();
  if (features.payroll) redirect("/payroll/employees");
  if (!features.attendance && !features.paidLeave) redirect("/");
  const user = await currentUser();
  const rows = await listDirectoryEmployees(await db());
  return (
    <Directory
      today={todayInJapan()}
      rows={rows}
      owner={user.state !== "unregistered" && user.role === "owner"}
      add={(await searchParams).add === "1"}
    >
      <WorkforceNavigation section="employees" />
    </Directory>
  );
}
