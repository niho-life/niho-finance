import {
  activePayrollNoticeIds,
  activeLaborNoticeIds,
  claimNotificationDelivery,
  captureCashPlanMonthStart,
  expireUnconfirmedNotifications,
  finishNotificationDelivery,
  queueDuePayrollDeliveries,
  queueYearEndReminders,
} from "@niho-finance/db";
import { appEnv } from "../env";
import { sendMail } from "../mail";
import type { JobContext, JobSummary } from "./run";

type Delivery = NonNullable<Awaited<ReturnType<typeof claimNotificationDelivery>>>;

const SUBJECTS: Record<Delivery["kind"], string> = {
  document_approval_requested: "承認待ちの書類",
  document_approval_returned: "差し戻された書類",
  document_approval_completed: "発行された書類",
  preapproval_requested: "承認待ちの事前申請",
  preapproval_approved: "承認された事前申請",
  preapproval_returned: "差し戻された事前申請",
  preapproval_rejected: "却下された事前申請",
  approval_requested: "承認待ちの申請",
  expense_returned: "差し戻された申請",
  expense_rejected: "却下された申請",
  expense_paid: "支払済みの立替精算",
  expense_payment_cancelled: "支払を取り消した立替精算",
  payroll_published: "公開された給与資料",
  labor_notice_issued: "交付された労働条件通知書",
  year_end_requested: "年末調整の入力依頼",
  comment_received: "帳簿へのコメント",
};

export function notificationMessage(
  kind: Delivery["kind"],
  resources: readonly (string | null)[],
  appUrl: string,
  paymentRequest = false,
  details: readonly string[] = [],
) {
  const count = resources.length;
  const base = paymentRequest
    ? "/me/payment-requests"
    : kind.startsWith("preapproval_") && count === 1
      ? "/me/preapprovals"
      : kind.startsWith("document_approval_")
        ? "/me/issue-requests"
        : kind === "payroll_published"
          ? "/me/payslips"
          : kind === "year_end_requested"
            ? "/me/year-end"
            : kind === "labor_notice_issued"
              ? "/me/payslips/terms"
              : kind === "comment_received"
                ? "/actions"
                : "/me/expenses";
  const single = resources[0];
  const scoped =
    (base === "/me/expenses" ||
      base === "/me/issue-requests" ||
      base === "/me/preapprovals" ||
      base === "/me/payment-requests") &&
    count === 1 &&
    single !== null &&
    single !== undefined;
  const detail = scoped ? `/${encodeURIComponent(single)}` : "";
  const url = new URL(paymentRequest && !scoped ? "/me/expenses" : base + detail, appUrl);
  return {
    subject: `${SUBJECTS[kind]}が ${count} 件あります`,
    text: [`${count} 件`, ...details, "", url.href, ""].join("\n"),
  };
}

export async function notificationsJob({ prisma, startedAt }: JobContext): Promise<JobSummary> {
  const appUrl = appEnv().NIHO_FINANCE_APP_URL;
  if (!appUrl) throw new Error("本人の画面の URL を設定してください");
  const cashPlanCaptured = await captureCashPlanMonthStart(prisma, startedAt);
  await expireUnconfirmedNotifications(prisma, startedAt);
  await queueDuePayrollDeliveries(prisma, startedAt);
  await queueYearEndReminders(prisma, startedAt);
  const counts = { sent: 0, retry: 0, uncertain: 0, skipped: 0 };
  for (let batch = 0; batch < 20; batch += 1) {
    const delivery = await claimNotificationDelivery(prisma, startedAt);
    if (!delivery) break;
    const recipient = await prisma.user.findFirst({
      where: { id: delivery.recipientId, isActive: true },
      select: { email: true },
    });
    let outcome: keyof typeof counts = "skipped";
    const resources =
      delivery.kind === "payroll_published"
        ? await activePayrollNoticeIds(
            prisma,
            delivery.recipientId,
            delivery.resourceIds,
            startedAt,
          )
        : delivery.kind === "labor_notice_issued"
          ? await activeLaborNoticeIds(prisma, delivery.recipientId, delivery.resourceIds)
          : delivery.resourceIds;
    if (recipient && resources.length > 0) {
      const message = notificationMessage(
        delivery.kind,
        resources,
        appUrl,
        delivery.paymentRequest,
        delivery.details,
      );
      const result = await sendMail({ ...message, to: [recipient.email], trackDelivery: true });
      outcome = result.ok
        ? "sent"
        : result.deliveryFailure === "smtp_unknown"
          ? "uncertain"
          : "retry";
    }
    await finishNotificationDelivery(prisma, delivery.id, new Date(), outcome);
    counts[outcome] += delivery.resourceIds.length;
  }
  return { ...counts, cashPlanCaptured };
}
