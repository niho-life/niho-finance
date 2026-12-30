import { wageDefaults } from "./wage-values";
import {
  listEmployeeProfileSummaries,
  listEmployees,
  getPayrollSettings,
  listOnboardingRequests,
  listSegments,
  todayInJapan,
  userDisplayName,
  USER_ROLE_LABELS,
} from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import {
  findKenpoTable,
  INSURANCE_SETTINGS_REQUIRED,
  findPensionTable,
  PayrollTableMissingError,
  yearMonthOf,
} from "@niho-finance/payroll";
import type { Metadata } from "next";
import { requirePageRole, currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { TABLE_MISSING_HINT } from "../_lib/labels";
import { ButtonLink } from "@/components/ui/button";
import { PayrollHeader } from "../_components/payroll-header";
import { EmployeesTable, type EmployeeRow, type GradeTool } from "./employees-table";

export const metadata: Metadata = { title: "従業員" };

/** Whether 「報酬月額から求める」 works this month (the kenpo and pension tables in force). */
function gradeTool(prefecture: string | null): GradeTool {
  if (!prefecture) return { available: false, reason: INSURANCE_SETTINGS_REQUIRED };
  const month = yearMonthOf(todayInJapan());
  try {
    const tables = [findKenpoTable(month, prefecture), findPensionTable(month)];
    return { available: true, basis: tables.map((table) => table.title).join(" / ") };
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    return {
      available: false,
      reason: `${error.message}。それまでは標準報酬月額を直接入れてください（${TABLE_MISSING_HINT}）`,
    };
  }
}

/** 従業員 (22-payroll §6.2): the list (役員を含む), and a sheet to add or edit. */
export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("payroll");
  const { add, employee: employeeParam } = await searchParams;
  const prisma = await db();
  const user = await currentUser();
  const features = await loadCompanyFeatures();
  const [settings, employees, profiles, requests, segments, unlinkedUsers] = await Promise.all([
    getPayrollSettings(prisma),
    listEmployees(prisma),
    listEmployeeProfileSummaries(prisma),
    listOnboardingRequests(prisma),
    listSegments(prisma),
    user.state === "registered" && user.role === "owner"
      ? prisma.user.findMany({
          where: { isActive: true, employeeId: null, role: { in: ["owner", "accountant"] } },
          select: { id: true, name: true, email: true, role: true },
          orderBy: [{ name: "asc" }, { email: "asc" }],
        })
      : null,
  ]);
  const segmentNames = new Map(segments.map(({ id, name }) => [id, name]));
  const profileByEmployee = new Map(profiles.map((profile) => [profile.employeeId, profile]));
  const employeeSegments = new Map(
    profiles.map(({ employeeId, defaultSegmentId }) => [
      employeeId,
      defaultSegmentId ? (segmentNames.get(defaultSegmentId) ?? "") : "",
    ]),
  );
  const rows: EmployeeRow[] = employees.map((employee) => ({
    id: employee.id,
    name: employee.name,
    address: profileByEmployee.get(employee.id)?.addressMunicipality ?? "",
    bank: profileByEmployee.get(employee.id)?.bankMasked ?? "",
    kind: employee.kind,
    birthDate: employee.birthDate,
    hiredOn: employee.hiredOn ?? "",
    segment: employeeSegments.get(employee.id) ?? "",
    ...wageDefaults(employee),
    basePay: formatYenInput(employee.basePay),
    commuteAllowance: formatYenInput(employee.commuteAllowance),
    socialInsured: employee.socialInsured,
    insuredFrom: employee.insuredFrom ?? "",
    healthSmr: formatYenInput(employee.healthSmr),
    pensionSmr: formatYenInput(employee.pensionSmr),
    employmentInsured: employee.employmentInsured,
    taxColumn: employee.taxColumn,
    dependents: employee.dependents,
    residentTax: formatYenInput(employee.residentTax),
    isActive: employee.isActive,
    leftOn: employee.leftOn ?? "",
  }));
  return (
    <>
      <PayrollHeader
        title="給与"
        section="employees"
        actions={
          <ButtonLink
            href="/payroll/employees/onboarding?request=1"
            variant="primary"
            size="sm"
            className="min-h-11"
          >
            入社の依頼
          </ButtonLink>
        }
      />
      <EmployeesTable
        showSegments={features.segments}
        employees={rows}
        pendingRequests={requests.filter(
          ({ employeeId, status }) => !employeeId && status !== "imported",
        )}
        linkableUsers={
          unlinkedUsers?.map((user) => ({
            id: user.id,
            label: `${userDisplayName(user)}（${USER_ROLE_LABELS[user.role]}）`,
          })) ?? null
        }
        gradeTool={gradeTool(settings.kenpoPrefecture)}
        startAdding={add === "1"}
        openEmployeeId={
          typeof employeeParam === "string" && employees.some(({ id }) => id === employeeParam)
            ? employeeParam
            : null
        }
      />
    </>
  );
}
