import {
  booksEnabled,
  ensureFiscalYears,
  deadlinePath,
  runInTransaction,
  queueChatDeadlines,
  queueChatFailure,
  loadOpenCalendarItems,
  runRecurringInvoiceAutomation,
  getInvoiceDetail,
  invoiceMailSchema,
  listDocumentPresets,
  markCalendarItemsNotified,
  selectCalendarNotices,
  syncCalendarItems,
  type CalendarNotice,
  type CalendarNoticeStage,
} from "@niho-finance/db";
import { appEnv } from "../env";
import { displayDate } from "@niho-finance/ledger";
import { prepareIssuedInvoice } from "@/app/(app)/invoices/_lib/evidence";
import { deliverReviewedInvoiceMail } from "@/app/(app)/invoices/_lib/mail";
import { buildInvoiceMailDraft } from "@/app/(app)/invoices/_lib/mail-draft";
import { checkMail, sendMail, mailSource } from "../mail";
import { JOB_ACTOR, type JobContext, type JobSummary } from "./run";

/*
 * calendar-notify (daily, 09:00 JST; docs/ops/deploy.md §6): brings the deadlines in line with the
 * fiscal years, then mails the ones within 7 days, due today or overdue in one message. Items are
 * marked as notified only after the mail went out; a failed mail fails the job and is retried by
 * the next day's run. On a day without notices the mail route is still checked (SMTP login), so a
 * broken app password fails the job, and alerts, before a deadline mail is due.
 */

const SECTIONS: readonly (readonly [CalendarNoticeStage, string])[] = [
  ["preparation", "電子申告の準備"],
  ["week", "7 日以内"],
  ["today", "本日"],
  ["overdue", "期限超過"],
];

/** The mail body: one heading per stage that has items, then the screens' URL. */
export function calendarNoticeText(
  notices: readonly CalendarNotice[],
  appUrl?: string,
  books = true,
): string {
  const blocks: string[] = [];
  for (const [stage, heading] of SECTIONS) {
    const lines = notices
      .filter((notice) => notice.stage === stage)
      .map(
        ({ item }) =>
          `- ${displayDate(item.dueDate)} ${item.title}${item.note ? `（${item.note}）` : ""}`,
      );
    if (lines.length > 0) blocks.push([heading, ...lines].join("\n"));
  }
  if (appUrl) blocks.push(new URL(deadlinePath(books), appUrl).href);
  return `${blocks.join("\n\n")}\n`;
}

export async function calendarNotifyJob({ prisma, today }: JobContext): Promise<JobSummary> {
  const books = await booksEnabled(prisma);
  if (!books) await runInTransaction(prisma, (tx) => ensureFiscalYears(tx, today));
  const automation = await runRecurringInvoiceAutomation(prisma, today, async (id, key, send) => {
    const options = { actor: JOB_ACTOR };
    const { pdfDocumentId, error } = await prepareIssuedInvoice(prisma, id, options);
    if (error) return error;
    if (!pdfDocumentId) return "発行した PDF を証憑に保存してください";
    if (!send) return null;
    const source = await mailSource("customer", { db: prisma });
    if (source.mode === "stopped") return "送信メールが止まっています";
    if (source.mode !== "smtp") return "差出の設定を確認してください";
    const detail = await getInvoiceDetail(prisma, id, { today });
    if (!detail?.recipient.email || !detail.recipient.partnerIsActive)
      return "取引先と宛先を確認してください";
    const presets = await listDocumentPresets(prisma);
    const mail = invoiceMailSchema.safeParse(buildInvoiceMailDraft(detail, presets.invoice));
    if (!mail.success) return "宛先とメールの内容を確認してください";
    const result = await deliverReviewedInvoiceMail(
      prisma,
      id,
      {
        key,
        source,
        pdfDocumentId,
        review: { mode: "unsent" },
      },
      mail.data,
      options,
    );
    if (result.status === "sent" || result.status === "already_sent") return null;
    if (result.status === "retryable") return result.message;
    if (result.status === "uncertain" && result.message) return result.message;
    return "メールの送付結果を確認してください";
  });
  if (automation.failed) await queueChatFailure(prisma, "invoices:" + today);
  const { created, updated, removed } = await runInTransaction(prisma, async (tx) => {
    const result = await syncCalendarItems(tx, { actor: JOB_ACTOR });
    await queueChatDeadlines(tx, today);
    return result;
  });
  const notices = selectCalendarNotices(await loadOpenCalendarItems(prisma), today);
  if (notices.length === 0) {
    const check = await checkMail(undefined, prisma);
    if (!check.ok) throw new Error(check.error);
    return {
      automationFailed: automation.failed,
      created,
      updated,
      removed,
      notified: 0,
      transport: check.transport,
    };
  }

  const result = await sendMail({
    subject: `期限のお知らせ（${displayDate(today)}）`,
    text: calendarNoticeText(notices, appEnv().NIHO_FINANCE_APP_URL, books),
  });
  if (!result.ok) {
    await queueChatFailure(prisma, "calendar:" + today);
    throw new Error(result.error);
  }
  await markCalendarItemsNotified(
    prisma,
    notices.map((notice) => notice.item.id),
    today,
    { actor: JOB_ACTOR },
  );
  const check = await checkMail(undefined, prisma, true);
  if (!check.ok) throw new Error(check.error);
  const count = (stage: CalendarNoticeStage) =>
    notices.filter((notice) => notice.stage === stage).length;
  return {
    automationFailed: automation.failed,
    created,
    updated,
    removed,
    notified: notices.length,
    week: count("week"),
    today: count("today"),
    overdue: count("overdue"),
    transport: result.transport,
  };
}
