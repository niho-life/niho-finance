import {
  expenseReportHistory,
  expenseReportLines,
  type listCardReceipts,
  type listExpenseReports,
  type listPaymentRequests,
} from "@niho-finance/db";

export function reportRow(report: Awaited<ReturnType<typeof listExpenseReports>>["own"][number]) {
  const lines = expenseReportLines(report.lines);
  return {
    id: report.id,
    title: report.title,
    kind: "立替精算",
    status: report.status,
    updatedAt: report.updatedAt,
    date:
      expenseReportHistory(report.history)
        .filter((entry) => entry.action === "申請")
        .at(-1)?.at ?? report.createdAt,
    href: `/me/expenses?report=${report.id}`,
    detail: `${lines.length} 件`,
    total: lines.reduce((sum, line) => sum + BigInt(line.amount), 0n),
  };
}

export function cardRow(row: Awaited<ReturnType<typeof listCardReceipts>>[number]) {
  return {
    id: row.id,
    title: row.description,
    kind: "会社のカード",
    label: row.label,
    date: row.submittedAt,
    updatedAt: row.withdrawnAt ?? row.submittedAt,
    href: `/me/expenses?card=${row.id}`,
    detail: row.itemName,
    total: row.amount,
  };
}

export function paymentRow(payment: Awaited<ReturnType<typeof listPaymentRequests>>[number]) {
  return {
    id: payment.id,
    title: payment.description || payment.document.originalName || "請求書",
    kind: "支払依頼",
    status: payment.status,
    updatedAt: payment.updatedAt,
    date: payment.submittedAt ?? payment.createdAt,
    href: `/me/payment-requests/${payment.id}`,
    detail: payment.partner?.name,
    total: payment.amount,
  };
}

export function approvalRows(
  reports: Awaited<ReturnType<typeof listExpenseReports>>["approvals"],
  payments: Awaited<ReturnType<typeof listPaymentRequests>>,
  approverId: string,
) {
  return [
    ...reports.map((row) => ({
      ...reportRow(row),
      applicant: row.claimant.name,
      href: `/me/expenses/${row.id}`,
    })),
    ...payments
      .filter((row) => row.approverId === approverId && row.status === "pending")
      .map((row) => ({ ...paymentRow(row), applicant: row.claimant.name })),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}
