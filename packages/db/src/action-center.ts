import type { CalendarDate, InvoiceDocType } from "@niho-finance/ledger";
import type { Db } from "./audit";
import type { UserRole } from "./prisma";
import type { TimestampSettings } from "./timestamp-settings";
import { mailDeliveryActions, type MailDeliveryStatus } from "./features/delivery-actions";
import { externalApi } from "./features/external-api";
import { loadCommentActions } from "./comments";
import { booksEnabled } from "./company-features";
import { features } from "./features";
import type { Feature } from "./features/types";

export const ACTION_CATEGORY_LABELS = {
  record: "記録",
  sales: "請求・入金",
  payment: "支払",
  deadline: "期限",
} as const;

export type ActionCategory = keyof typeof ACTION_CATEGORY_LABELS;

type ActionKind =
  | "statement"
  | "document"
  | "receivedInvoice"
  | "deposit"
  | "invoice"
  | "payment"
  | "deadline"
  | "problem"
  | "waiting"
  | "comment";

export interface ActionItem {
  key: string;
  category: ActionCategory;
  kind: ActionKind;
  salesDocumentType?: InvoiceDocType | "receipt";
  convertToInvoiceHref?: string;
  date: CalendarDate | null;
  dueDate?: CalendarDate | null;
  title: string;
  partner?: string | null | undefined;
  detail?: string | null;
  status: string;
  tone?: "ok" | "warn" | "danger";
  amount?: bigint | null;
  /** Precise display-only amount read from a non-JPY document. */
  foreignAmount?: { currency: string; amount: string } | null;
  /** Unsaved values shown with the proposal treatment. */
  estimated?: { date?: boolean; amount?: boolean; partner?: boolean };
  label: string;
  href?: string;
  statementId?: string;
  stripe?: { account: string; id: string; kind: "payment" | "dispute" };
  offsetId?: string;
  cardReview?: boolean;
  documentId?: string;
  waitId?: string;
  calendarId?: string;
  walletId?: string;
  canRecordReceipt?: boolean;
  /** The statement line of this item can also be recorded as something else. */
  canRecordStatement?: boolean;
  evidence?: EvidenceCandidate[];
}

export interface EvidenceCandidate {
  id: string;
  date: CalendarDate;
  amount: bigint | null;
  foreignAmount?: { currency: string; amount: string } | null;
  title: string | null;
  partner: string | null;
  samePartner: boolean;
  days: number;
}

export function summarizeActionItems(items: readonly ActionItem[]) {
  const counts: Record<ActionCategory, number> = { record: 0, sales: 0, payment: 0, deadline: 0 };
  for (const item of items) counts[item.category] += 1;
  return { total: items.length, counts, urgent: items.slice(0, 3) };
}

/** カードの異議申し立てと、送信メールの停止・確認待ちの予約は、期日に関係なく先頭に出す。 */
function comesFirst(item: ActionItem) {
  return item.stripe?.kind === "dispute" || /^mail-(?:stopped|held):/.test(item.key);
}

function compareActionItems(a: ActionItem, b: ActionItem) {
  const first = Number(comesFirst(b)) - Number(comesFirst(a));
  if (first) return first;
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    if (a.dueDate || b.dueDate) return a.dueDate ? -1 : 1;
  }
  const byDate = (b.date ?? "").localeCompare(a.date ?? "");
  if (byDate) return byDate;
  if (a.key.startsWith("statement:") && b.key.startsWith("statement:")) {
    return b.key.localeCompare(a.key);
  }
  return a.key.localeCompare(b.key);
}

export interface ActionOptions {
  mailStatus?: MailDeliveryStatus;
  books?: boolean;
  invoices?: Awaited<ReturnType<NonNullable<Feature["invoices"]>>>;
  payrollDetail?: boolean;
  commentRole?: UserRole;
  notificationFailures?: number;
  offsiteLastAt?: string;
  offsiteUnconfirmedSince?: string;
  customerActorId?: string | undefined;
  expenseApprovalActorId?: string | undefined;
  showExpenseReportsToPay?: boolean;
  /** Set while タイムスタンプ is on (13 §4.3). */
  timestamp?: TimestampSettings | null;
}

export async function loadActionCenter(db: Db, today: CalendarDate, options: ActionOptions = {}) {
  const books = await booksEnabled(db);
  const comments = options.commentRole
    ? await loadCommentActions(db, options.commentRole, options)
    : [];
  const visible =
    options.commentRole === "viewer" && !books
      ? comments.filter((item) => item.href?.startsWith("/books/evidence/"))
      : comments;
  const invoices =
    options.commentRole === "viewer"
      ? undefined
      : await features.find((feature) => feature.invoices)?.invoices?.(db, today);
  return collectActions(
    [...features, externalApi],
    db,
    today,
    { ...options, books, invoices },
    visible,
  );
}

export async function collectActions(
  declarations: readonly Feature[],
  db: Db,
  today: CalendarDate,
  options: ActionOptions,
  comments: ActionItem[] = [],
) {
  const items: ActionItem[] = [];
  const waiting: ActionItem[] = [];
  let pending = declarations.flatMap((feature) =>
    feature.actions ? [feature.actions(db, today, options)] : [],
  );
  while (pending.length) {
    const next: typeof pending = [];
    for (const actions of pending) {
      const batch = await actions.next();
      if (batch.done) {
        if (batch.value) waiting.push(...batch.value);
      } else {
        if (batch.value) items.push(...batch.value);
        next.push(actions);
      }
    }
    pending = next;
  }
  if (options.mailStatus && options.commentRole)
    items.push(...(await mailDeliveryActions(db, options.commentRole, options.mailStatus)));
  items.push(...comments);
  items.sort(compareActionItems);
  if (options.commentRole === "viewer") return { items, waiting, ...summarizeActionItems(items) };
  if (
    options.commentRole === "owner" &&
    (await db.chatSettings.findFirst({
      where: { stoppedAt: { not: null }, company: { chatNotificationsEnabled: true } },
      select: { companyId: true },
    }))
  ) {
    items.unshift({
      key: "chat-failure",
      category: "record",
      kind: "problem",
      date: today,
      title: "チャットへの通知を確認",
      status: "停止中",
      tone: "warn",
      label: "設定を開く",
      href: "/settings/chat",
    });
  }
  const overdue = (time?: string) => time && Date.now() - Date.parse(time) > 36 * 60 * 60 * 1000;
  const late = overdue(options.offsiteLastAt);
  if (options.commentRole === "owner" && (late || overdue(options.offsiteUnconfirmedSince))) {
    items.unshift({
      key: late ? "offsite-failure" : "offsite-key",
      category: "record",
      kind: "problem",
      date: today,
      title: late ? "控えをサーバーの外へ送れていません" : "控えの復元の鍵を確かめる",
      status: late ? "送信を要確認" : "鍵を要確認",
      tone: "warn",
      label: "設定を開く",
      href: "/settings/export",
    });
  }
  const failures = options.notificationFailures ?? 0;
  if (failures > 0)
    items.unshift({
      key: "notification-failures",
      category: "deadline",
      kind: "problem",
      date: today,
      title: `利用者通知を ${failures} 件確認`,
      status: "送信を要確認",
      tone: "warn",
      label: "記録を見る",
      href: "/settings/audit-log?entity=notification",
    });
  return { items, waiting, ...summarizeActionItems(items) };
}
