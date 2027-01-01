import { features } from "@/features";
import {
  deliverChatNotifications,
  claimNotificationDelivery,
  expireUnconfirmedNotifications,
  finishNotificationDelivery,
} from "@niho-finance/db";
import { chatFetch } from "./chat-fetch";
import { appEnv } from "../env";
import { sendMail } from "../mail";
import type { JobContext, JobSummary } from "./run";

type Delivery = NonNullable<Awaited<ReturnType<typeof claimNotificationDelivery>>>;

const SUBJECTS: Record<Delivery["kind"], string> = {
  user_invited: "利用者の登録",
  onboarding_requested: "入社の入力依頼",
  onboarding_returned: "差し戻された入社の入力",
  document_approval_requested: "承認待ちの書類",
  document_approval_returned: "差し戻された書類",
  document_approval_completed: "発行された書類",
  leave_request_requested: "承認待ちの休暇申請",
  leave_request_approved: "承認された休暇申請",
  leave_request_returned: "差し戻された休暇申請",
  attendance_correction_requested: "承認待ちの勤怠修正",
  attendance_correction_approved: "承認された勤怠修正",
  attendance_correction_returned: "差し戻された勤怠修正",
  preapproval_requested: "承認待ちの事前申請",
  preapproval_approved: "承認された事前申請",
  preapproval_returned: "差し戻された事前申請",
  preapproval_rejected: "却下された事前申請",
  approval_requested: "承認待ちの申請",
  expense_returned: "差し戻された申請",
  expense_rejected: "却下された申請",
  expense_paid: "支払済みの立替精算",
  expense_payment_cancelled: "支払を取り消した立替精算",
  expense_cancelled: "取消された申請",
  payroll_published: "公開された給与資料",
  payroll_adjusted: "更新された給与明細",
  labor_notice_issued: "交付された労働条件通知書",
  year_end_requested: "年末調整の入力依頼",
  employee_profile_returned: "差し戻された登録情報の変更届",
  comment_received: "帳簿へのコメント",
};

export function notificationMessage(
  kind: Delivery["kind"],
  resources: readonly (string | null)[],
  appUrl: string,
  paymentRequest = false,
  details: readonly string[] = [],
  options: { onboardingDueDates?: readonly string[] } = {},
) {
  const count = resources.length;
  const onboarding = kind === "onboarding_requested" || kind === "onboarding_returned";
  const attendance = kind.startsWith("attendance_correction_");
  const target = kind.startsWith("leave_request_")
    ? "/me/leave"
    : attendance
      ? count === 1
        ? "/me/attendance/corrections"
        : "/me/attendance"
      : onboarding
        ? "/me/onboarding"
        : kind === "user_invited"
          ? "/me"
          : paymentRequest
            ? "/me/payment-requests"
            : kind.startsWith("preapproval_") && count === 1
              ? "/me/preapprovals"
              : kind.startsWith("document_approval_")
                ? "/me/issue-requests"
                : kind === "payroll_published" || kind === "payroll_adjusted"
                  ? "/me/payslips"
                  : kind === "year_end_requested"
                    ? "/me/year-end"
                    : kind === "labor_notice_issued"
                      ? "/me/payslips/terms"
                      : kind === "employee_profile_returned"
                        ? "/me/profile"
                        : kind === "comment_received"
                          ? "/actions"
                          : "/me/expenses";
  const base =
    target === "/me" ||
    target === "/actions" ||
    target === "/me/profile" ||
    features.some((feature) => feature.notificationPaths?.includes(target))
      ? target
      : "/me";
  const single = resources[0];
  const scoped =
    (base === "/me/expenses" ||
      base === "/me/issue-requests" ||
      base === "/me/attendance/corrections" ||
      base === "/me/leave" ||
      base === "/me/preapprovals" ||
      base === "/me/payment-requests" ||
      base === "/me/payslips") &&
    count === 1 &&
    single !== null &&
    single !== undefined;
  const detail = scoped ? `/${encodeURIComponent(single)}` : "";
  const url = new URL(
    base === "/me/payment-requests" && !scoped ? "/me/expenses" : base + detail,
    appUrl,
  );
  return {
    subject: `${SUBJECTS[kind]}が ${count} 件あります`,
    text: onboarding
      ? `本人の画面を開き、入社の情報を入力して提出してください。${options.onboardingDueDates?.length ? `\n入社予定日（提出期限） ${options.onboardingDueDates.join("、")}` : ""}\n\n${url.href}\n`
      : kind === "user_invited"
        ? `本人の画面を開いて登録内容を確認してください。\n\n${url.href}\n`
        : [`${count} 件`, ...details, "", url.href, ""].join("\n"),
  };
}

export async function notificationsJob({ prisma, startedAt }: JobContext): Promise<JobSummary> {
  const appUrl = appEnv().NIHO_FINANCE_APP_URL;
  if (!appUrl) throw new Error("本人の画面の URL を設定してください");
  const cashPlanCaptured =
    (await features
      .find((feature) => feature.captureCashPlanMonthStart)
      ?.captureCashPlanMonthStart?.(prisma, startedAt)) ?? false;
  await expireUnconfirmedNotifications(prisma, startedAt);
  for (const feature of features) await feature.notify?.(prisma, startedAt);
  const counts = { sent: 0, retry: 0, uncertain: 0, skipped: 0 };
  for (let batch = 0; batch < 20; batch += 1) {
    const delivery = await claimNotificationDelivery(prisma, startedAt);
    if (!delivery) break;
    const recipient = await prisma.user.findFirst({
      where: { id: delivery.recipientId, isActive: true },
      select: { email: true },
    });
    let outcome: keyof typeof counts = "skipped";
    const payroll = features.find((feature) => feature.payrollNotices)?.payrollNotices;
    const resources =
      delivery.kind === "payroll_published"
        ? await payroll?.activePayrollNoticeIds(
            prisma,
            delivery.recipientId,
            delivery.resourceIds,
            startedAt,
          )
        : delivery.kind === "labor_notice_issued"
          ? await payroll?.activeLaborNoticeIds(prisma, delivery.recipientId, delivery.resourceIds)
          : delivery.resourceIds;
    if (recipient && resources && resources.length > 0) {
      const message = notificationMessage(
        delivery.kind,
        resources,
        appUrl,
        delivery.paymentRequest,
        delivery.details,
        delivery.kind === "onboarding_requested" || delivery.kind === "onboarding_returned"
          ? {
              onboardingDueDates: (
                await prisma.employeeOnboarding.findMany({
                  where: { id: { in: resources.filter((id): id is string => id !== null) } },
                  select: { id: true, hiredOn: true },
                })
              ).map(({ hiredOn }) => {
                const date = hiredOn.toISOString().slice(0, 10);
                const [year, month, day] = date.split("-");
                return `${year}年${Number(month)}月${Number(day)}日`;
              }),
            }
          : undefined,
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
  try {
    await deliverChatNotifications(prisma, appUrl, chatFetch);
  } catch {
    throw new Error("チャットへの通知を処理できませんでした");
  }
  return { ...counts, cashPlanCaptured };
}
