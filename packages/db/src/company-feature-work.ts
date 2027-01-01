import { paidLeaveWork } from "./paid-leave";
import { todayInJapan } from "./dates";
import type { Db } from "./audit";
import type { CompanyFeatureKey } from "./company-features";
import { LABOR_INSURANCE_FILING_PREFIX } from "./labor-insurance";
import { listManualOpenTrades } from "./manual-trades";
import { listPayablesForCashflow } from "./payables";

/** Work left in each feature, shown before it is turned off. The work itself stays reachable. */
export async function countOpenFeatureWork(db: Db): Promise<Record<CompanyFeatureKey, number>> {
  const [
    invoices,
    payables,
    manualPayables,
    reports,
    paymentRequests,
    preapprovals,
    paidLeave,
    attendance,
    payroll,
  ] = await Promise.all([
    db.invoice.count({
      where: { docType: "invoice", status: { in: ["draft", "issued", "sent"] } },
    }),
    listPayablesForCashflow(db),
    listManualOpenTrades(db, "payable"),
    db.expenseReport.count({ where: { status: { in: ["pending", "returned", "payable"] } } }),
    db.paymentRequest.count({ where: { status: { in: ["pending", "returned"] } } }),
    db.preapprovalRequest.count({ where: { status: { in: ["pending", "returned"] } } }),
    paidLeaveWork(db, todayInJapan()),
    db.attendanceCorrection.count({ where: { status: "pending" } }),
    db.calendarItem.count({
      where: {
        completedAt: null,
        OR: ["payroll.", LABOR_INSURANCE_FILING_PREFIX].map((startsWith) => ({
          ruleKey: { startsWith },
        })),
      },
    }),
  ]);
  return {
    invoicing: invoices,
    payables: payables.length + manualPayables.length,
    // 事前申請 goes with it: it needs 経費の申請.
    expenseRequests: reports + paymentRequests + preapprovals,
    preapproval: preapprovals,
    paidLeave:
      paidLeave.waiting +
      paidLeave.urgent +
      (await db.leaveRequest.count({ where: { status: "pending" } })),
    attendance,
    payroll,
    planning: 0,
    chatNotifications: 0,
    monthlyAdjustments: 0,
    externalApi: 0,
  };
}
