import { CsvButton } from "../../employees/csv-sheet";
import { wageDefaults } from "./wage-values";
import {
  listEmployeeProfileSummaries,
  listEmployees,
  listDirectoryEmployees,
  getPayrollSettings,
  listOnboardingRequests,
  listSegments,
  userDisplayName,
  USER_ROLE_LABELS,
} from "@niho-finance/db";
import { redirect } from "next/navigation";
import { gradeTool } from "./grade-tool";
import type { Metadata } from "next";
import { requirePageRole, currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { ButtonLink } from "@/components/ui/button";
import { PayrollHeader } from "../_components/payroll-header";
import { EmployeesTable, type ListRow } from "./employees-table";

export const metadata: Metadata = { title: "従業員" };

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("payroll");
  const { add, employee: employeeParam } = await searchParams;
  if (typeof employeeParam === "string" && employeeParam && !/^[.]{1,2}$/.test(employeeParam)) {
    redirect(`/payroll/employees/${encodeURIComponent(employeeParam)}`);
  }
  const prisma = await db();
  const user = await currentUser();
  const features = await loadCompanyFeatures();
  const [settings, employees, missing, profiles, requests, segments, unlinkedUsers] =
    await Promise.all([
      getPayrollSettings(prisma),
      listEmployees(prisma),
      listDirectoryEmployees(prisma, true),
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
  const employeeSegments = new Map(
    profiles.map(({ employeeId, defaultSegmentId }) => [
      employeeId,
      defaultSegmentId ? (segmentNames.get(defaultSegmentId) ?? "") : "",
    ]),
  );
  const rows: ListRow[] = employees.map((employee) => ({
    id: employee.id,
    name: employee.name,
    kind: employee.kind,
    hiredOn: employee.hiredOn ?? "",
    segment: employeeSegments.get(employee.id) ?? "",
    ...wageDefaults(employee),
    isActive: employee.isActive,
    leftOn: employee.leftOn ?? "",
  }));
  rows.push(
    ...missing.map(({ id, name, kind, hiredOn, leftOn, isActive }): ListRow => ({
      id,
      name,
      kind,
      hiredOn: hiredOn ?? "",
      leftOn: leftOn ?? "",
      isActive,
      segment: "",
      ...wageDefaults(),
      missing: true,
    })),
  );
  return (
    <>
      <PayrollHeader
        title="給与"
        section="employees"
        actions={
          <>
            <CsvButton owner={user.state !== "unregistered" && user.role === "owner"} />
            <ButtonLink
              href="/payroll/employees/onboarding?request=1"
              variant="primary"
              size="sm"
              className="min-h-11"
            >
              入社の依頼
            </ButtonLink>
          </>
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
      />
    </>
  );
}
