import type { Db } from "./audit";
import { SettingsError } from "./errors";
import type { FiscalYear } from "./prisma";

export class ApprovalIssueDateClosed extends SettingsError {
  constructor(invoice = false) {
    const label = invoice ? "売上の計上日" : "発行日";
    super(`${label}が締めた期間に入っています。${label}を直してください`, {
      field: invoice ? "revenueDate" : "issueDate",
    });
  }
}

export function assertApprovalIssuePeriod(
  year: FiscalYear,
  date: Date,
  approvalId?: string,
  invoice = false,
) {
  if (
    approvalId &&
    (year.status === "closed" || (year.lockedThrough && year.lockedThrough >= date))
  ) {
    throw new ApprovalIssueDateClosed(invoice);
  }
}

export async function assertInvoiceApprovalEditable(db: Db, invoiceId: string) {
  const request = await db.documentIssueApproval.findUnique({
    where: { invoiceId },
    select: { status: true },
  });
  if (request?.status === "pending")
    throw new SettingsError("承認を申請した書類は、差戻し後に編集できます");
}

export async function assertInvoiceApprovalForIssue(
  db: Db,
  invoiceId: string,
  approvalId?: string,
) {
  const request = await db.documentIssueApproval.findUnique({
    where: { invoiceId },
    select: { id: true, status: true },
  });
  if (!request && !approvalId) return;
  if (!approvalId || request?.id !== approvalId || request.status !== "pending") {
    throw new SettingsError("この書類は本人の画面で申請し、承認して発行してください");
  }
}

export async function assertReceiptApprovalForIssue(
  db: Db,
  source: { sourceInvoiceId: string } | { journalEntryId: string },
  approvalId?: string,
) {
  const request = await db.documentIssueApproval.findFirst({
    where: { ...source, status: "pending" },
    select: { id: true },
  });
  if (request?.id !== approvalId)
    throw new SettingsError("この領収書は承認の申請から発行してください");
}
