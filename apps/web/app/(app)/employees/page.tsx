import { listDirectoryEmployees, todayInJapan } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { currentUser, requirePageRole } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { WorkforceNavigation } from "@/components/attendance/workforce-header";
import { Directory } from "./directory";
import { features as declarations } from "@/features";

export const metadata = { title: "従業員" };

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{ add?: string }>;
}) {
  await requirePageRole("accountant");
  const features = await loadCompanyFeatures();
  if (features.payroll) redirect("/payroll/employees");
  if (
    !features.attendance &&
    !features.paidLeave &&
    !features.payables &&
    !features.expenseRequests
  )
    redirect("/");
  const user = await currentUser();
  const rows = await listDirectoryEmployees(await db());
  const BankSettings = declarations.find(
    (feature) => feature.EmployeeBankSettings,
  )?.EmployeeBankSettings;
  return (
    <Directory
      today={todayInJapan()}
      rows={rows}
      owner={user.state !== "unregistered" && user.role === "owner"}
      add={(await searchParams).add === "1"}
      bankSettings={
        BankSettings
          ? rows.map((row) => <BankSettings key={row.id} employeeId={row.id} />)
          : undefined
      }
    >
      <WorkforceNavigation section="employees" />
    </Directory>
  );
}
