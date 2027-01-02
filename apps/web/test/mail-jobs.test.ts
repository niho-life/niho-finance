import { afterEach, expect, it, vi } from "vitest";
import { calendarNotifyJob } from "../lib/jobs/calendar-notify";
import { scheduledDocumentMailJob } from "../lib/jobs/document-mail";
import { notificationsJob } from "../lib/jobs/notify";
import type { JobContext } from "../lib/jobs/run";

const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  hold: vi.fn(),
  finish: vi.fn(),
  chat: vi.fn(),
  notify: vi.fn(),
  send: vi.fn(),
  rows: vi.fn(),
  check: vi.fn(),
  deliver: vi.fn(),
  mark: vi.fn(),
  automation: vi.fn(),
}));
vi.mock("@/features", () => ({ features: [] }));
vi.mock("@/app/(app)/invoices/_lib/mail", () => ({ deliverReviewedInvoiceMail: mocks.deliver }));
vi.mock("@/app/(app)/invoices/_lib/receipt-mail", () => ({ deliverReceiptMail: mocks.deliver }));
vi.mock("@/app/(app)/invoices/_lib/evidence", () => ({
  prepareIssuedInvoice: () => ({ pdfDocumentId: "pdf" }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  getPrismaClient: () => ({ user: { findMany: () => [{ email: "owner@example.com" }] } }),
  getBranding: () => ({ name: "架空商事" }),
  mailSenderRows: mocks.rows,
  readMailPassword: () => "fixture-secret",
  booksEnabled: () => true,
  runRecurringInvoiceAutomation: mocks.automation,
  syncCalendarItems: () => ({}),
  queueChatDeadlines: vi.fn(),
  loadOpenCalendarItems: () => [],
  selectCalendarNotices: () => [
    { stage: "today", item: { id: "due", title: "納付", dueDate: "2027-01-01" } },
  ],
  markCalendarItemsNotified: mocks.mark,
  closeStalledDocumentMail: () => 0,
  claimScheduledDocumentMail: mocks.claim,
  holdScheduledDocumentMail: mocks.hold,
  finishScheduledDocumentMail: mocks.finish,
  readDocumentMailSchedule: () => ({ mail: {}, files: [] }),
  expireUnconfirmedNotifications: vi.fn(),
  claimNotificationDelivery: mocks.notify,
  deliverChatNotifications: mocks.chat,
}));
vi.mock("node:dns/promises", () => ({ lookup: () => [{ address: "8.8.8.8", family: 4 }] }));
vi.mock("nodemailer", () => ({
  createTransport: () => ({ sendMail: mocks.send, verify: mocks.check, close: vi.fn() }),
}));
const job = { prisma: {}, today: "2027-01-01", startedAt: new Date() } as unknown as JobContext;
const row = {
  id: "sender",
  status: "active",
  purpose: "customer",
  host: "smtp.example.com",
  port: 465,
  username: "fictional",
  fromName: "架空商事",
  fromAddress: "sender@example.com",
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("停止中は予約を待たせ、通知の取り出しを止め、チャットを続ける", async () => {
  vi.stubEnv("NIHO_FINANCE_APP_URL", "https://example.com");
  vi.stubEnv("NIHO_FINANCE_MAIL", "smtp");
  mocks.rows.mockReturnValue([{ ...row, stoppedAt: new Date() }]);
  await scheduledDocumentMailJob(job);
  await notificationsJob(job);
  expect(mocks.hold).toHaveBeenCalledTimes(1);
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(mocks.chat).toHaveBeenCalledTimes(1);
});
it("認証拒否で予約を戻し、次の回は新しい試行で送る", async () => {
  vi.stubEnv("NIHO_FINANCE_MAIL", "");
  mocks.rows.mockReturnValue([row]);
  const schedule = { id: "reservation", receiptId: "receipt" };
  mocks.claim
    .mockReturnValueOnce(schedule)
    .mockReturnValueOnce(null)
    .mockReturnValueOnce({ ...schedule, failure: "mail_sender" });
  mocks.deliver
    .mockReturnValueOnce({ status: "retryable", senderRetry: true })
    .mockReturnValueOnce({ status: "sent" });
  await scheduledDocumentMailJob(job);
  expect(mocks.finish).toHaveBeenCalledWith(
    job.prisma,
    schedule,
    { sent: false, failure: "mail_sender" },
    { actor: "system" },
  );
  expect((await scheduledDocumentMailJob(job)).sent).toBe(1);
  expect(mocks.deliver).toHaveBeenLastCalledWith(
    job.prisma,
    "receipt",
    expect.objectContaining({
      key: expect.not.stringMatching("reservation") as unknown,
      schedule: { id: "reservation", files: [] },
    }),
    {},
    "system",
  );
});
it("画面の設定だけで期限を管理者へ送り、別の取引先用も確認する", async () => {
  vi.stubEnv("NIHO_FINANCE_MAIL", "");
  vi.stubEnv("NIHO_FINANCE_MAIL_TO", "");
  mocks.automation.mockReturnValue({ failed: 0 });
  mocks.rows.mockReturnValue([
    row,
    { ...row, id: "internal", purpose: "internal", fromAddress: "internal@example.com" },
  ]);
  mocks.send.mockResolvedValue({ messageId: "id" });
  expect((await calendarNotifyJob(job)).notified).toBe(1);
  expect(mocks.send).toHaveBeenCalledWith(
    expect.objectContaining({
      to: ["owner@example.com"],
      from: { name: "架空商事", address: "internal@example.com" },
    }),
  );
  expect(mocks.mark).toHaveBeenCalledOnce();
  expect(mocks.check).toHaveBeenCalledOnce();
});
