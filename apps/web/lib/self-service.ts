import { features as declarations } from "@/features";
import { canHandleCustomers, recordsAttendanceToday } from "@niho-finance/db";
import { currentUser } from "./authz";
import { cache } from "react";
import { db, loadCompanyFeatures } from "./data";

export const hasSelfServiceYearEndRequest = cache(async (employeeId: string | null | undefined) =>
  employeeId && declarations.some((feature) => feature.payrollNotices)
    ? Boolean(
        await (
          await db()
        ).yearEndSubmission.findFirst({
          where: { employeeId },
          select: { id: true },
        }),
      )
    : false,
);

/** What the person's own screens offer: their account, their documents and 使う機能 (10 §4.9). */
export const loadSelfServiceAccess = cache(
  async (employeeId: string | null | undefined, payrollOnly: boolean) => {
    const [features, hasYearEndRequest, employee] = await Promise.all([
      loadCompanyFeatures(),
      payrollOnly ? false : hasSelfServiceYearEndRequest(employeeId),
      employeeId
        ? (await db()).employee.findUnique({
            where: { id: employeeId },
            select: { payrollReady: true },
          })
        : null,
    ]);
    const approvals = declarations.find((feature) => feature.hasAttendanceApprovals);
    // Payslips already published stay readable after 給与 is turned off.
    const payrollReady =
      declarations.some((feature) => feature.payrollNotices) && employee?.payrollReady === true;
    const payslips =
      payrollReady &&
      (features.payroll ||
        payrollOnly ||
        (await (
          await db()
        ).payrollDelivery.findFirst({
          where: { employeeId: employeeId!, electronic: true, revokedAt: null },
          select: { id: true },
        })) !== null);
    return {
      library: features.library && !payrollOnly,
      contracts:
        features.contracts &&
        !payrollOnly &&
        (await currentUser().then(
          (user) =>
            user.state === "registered" &&
            (user.role === "owner" ||
              user.role === "accountant" ||
              (user.role === "employee" &&
                !!user.id &&
                (declarations
                  .find((f) => f.hasAssignedContracts)
                  ?.hasAssignedContracts?.(user.id) ??
                  false))),
        )),
      workflow: features.workflow && !payrollOnly,
      hours: features.hours && !payrollOnly,
      customers:
        features.customers &&
        !payrollOnly &&
        (await currentUser().then(
          (user) =>
            user.state === "registered" && user.role === "employee" && canHandleCustomers(user),
        )),
      payrollReady,
      payrollOnly,
      hasEmployee: Boolean(employeeId),
      paidLeave:
        features.paidLeave &&
        !payrollOnly &&
        (!!employeeId || ((await approvals?.hasLeaveApprovals?.()) ?? false)),
      attendance:
        features.attendance &&
        !payrollOnly &&
        ((!!employeeId && (await recordsAttendanceToday(await db(), employeeId))) ||
          ((await approvals?.hasAttendanceApprovals?.()) ?? false)),
      hasYearEndRequest,
      expenseRequests: features.expenseRequests,
      payslips,
    };
  },
);
