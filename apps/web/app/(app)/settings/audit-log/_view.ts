import { DEAL_EXPORT_LABELS } from "@niho-finance/db";
import {
  AUDIT_LOG_VIEWS,
  integrationActorNames,
  type AuditLogFilter,
  type AuditLogRow,
  type AuditLogView,
  type PrismaClient,
} from "@niho-finance/db";
import { visibleAuditAction, visibleAuditTarget } from "@niho-finance/ledger";
import { displayActor, formatDateTime } from "@/lib/format";

export const AUDIT_LABELS = {
  operations: "操作",
  notifications: "通知",
  personal: "個人情報の閲覧",
};

export const AUDIT_COLUMNS = {
  operations: ["日時", "実行者", "操作", "対象", "内容"],
  notifications: ["日時", "宛先", "知らせたこと", "配信結果"],
  personal: ["日時", "見た人", "見た項目", "理由"],
};

export function auditView(value: unknown, entity: AuditLogFilter["entity"]): AuditLogView {
  if (AUDIT_LOG_VIEWS.some((view) => view === value)) return value as AuditLogView;
  return entity === "notification"
    ? "notifications"
    : entity === "personal_data"
      ? "personal"
      : "operations";
}

export function auditHref(
  view: AuditLogView,
  filters: Omit<AuditLogFilter, "page">,
  page = 1,
  path = "/settings/audit-log",
): string {
  const params = new URLSearchParams({ view });
  if (filters.entity && view === "operations") params.set("entity", filters.entity);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.actor) params.set("actor", filters.actor);
  if (filters.operation) params.set("operation", filters.operation);
  if (filters.q) params.set("q", filters.q);
  if (page > 1) params.set("page", String(page));
  return `${path}?${params.toString()}`;
}

const FIELDS: Readonly<Record<string, string>> = {
  audit_log_export: "監査ログの機微な値",
  employee_address: "住所",
  employee_bank_account: "振込先",
  employee_profile: "登録情報",
  employee_onboarding: "入社の情報",
  partner_bank_account: "取引先の振込先",
};

const NOTICES: Readonly<Record<string, string>> = {
  approval_requested: "承認待ちの申請",
  expense_returned: "差し戻された申請",
  expense_rejected: "却下された申請",
  expense_paid: "支払済みの立替精算",
  payroll_published: "給与資料の公開",
  labor_notice_issued: "労働条件通知書の交付",
  year_end_requested: "年末調整の入力依頼",
  comment_received: "帳簿へのコメント",
};

function auditData(row: AuditLogRow) {
  return row.after !== null && typeof row.after === "object" && !Array.isArray(row.after)
    ? row.after
    : {};
}

export async function presentAuditRows(
  db: PrismaClient,
  view: AuditLogView,
  rows: readonly AuditLogRow[],
  filterActors: readonly string[] = [],
) {
  const recipientIds =
    view === "notifications"
      ? rows.flatMap((row) => {
          const { recipientId } = auditData(row);
          return typeof recipientId === "string" ? [recipientId] : [];
        })
      : [];
  const noticeIds =
    view === "notifications" ? rows.flatMap((row) => (row.entityId ? [row.entityId] : [])) : [];
  const actorsToName = [...new Set([...rows.map(({ actor }) => actor), ...filterActors])];
  const [users, integrations, notices] = await Promise.all([
    db.user.findMany({
      where: {
        OR: [{ email: { in: actorsToName } }, { id: { in: recipientIds } }],
      },
      select: { id: true, name: true, email: true },
    }),
    integrationActorNames(db, actorsToName),
    noticeIds.length
      ? db.notification.findMany({
          where: { OR: [{ id: { in: noticeIds } }, { deliveryId: { in: noticeIds } }] },
          select: { id: true, deliveryId: true, kind: true },
        })
      : [],
  ]);
  const actors: Record<string, string> = {
    ...Object.fromEntries(users.map(({ email, name }) => [email, name ?? displayActor(email)])),
    ...integrations,
  };
  const recipients = new Map(users.map(({ id, name, email }) => [id, name ?? displayActor(email)]));
  const kinds = new Map<string, string>();
  for (const notice of notices) {
    kinds.set(notice.id, notice.kind);
    if (notice.deliveryId !== null) kinds.set(notice.deliveryId, notice.kind);
  }
  const cells = rows.map((row) => {
    const at = formatDateTime(row.at);
    const actor = actors[row.actor] ?? displayActor(row.actor);
    const action = visibleAuditAction(row.action);
    const target = visibleAuditTarget(row.entity, row.target);
    const data = auditData(row);
    if (view === "notifications") {
      const recipient =
        typeof data.recipientId === "string" ? recipients.get(data.recipientId) : null;
      const kind = row.entityId === null ? undefined : kinds.get(row.entityId);
      const count =
        typeof data.count === "number" ? ` · ${data.count.toLocaleString("ja-JP")} 件` : "";
      return [
        at,
        recipient ?? "—",
        `${(kind && NOTICES[kind]) || "利用者への通知"}${count}`,
        action,
      ];
    }
    if (view === "personal") {
      const field = typeof data.field === "string" ? FIELDS[data.field] : null;
      return [
        at,
        actor,
        [row.target ?? target, field].filter(Boolean).join(" · "),
        row.reason ?? "—",
      ];
    }
    return [
      at,
      actor,
      action,
      row.action === "export.download" && typeof data.kind === "string"
        ? (DEAL_EXPORT_LABELS[data.kind] ?? target)
        : row.entity === "ai_connection" && typeof data.client === "string"
          ? data.client
          : target,
      row.reason ?? (row.before === null && row.after === null ? "—" : "変更内容を開く"),
    ];
  });
  return { actors, cells };
}
