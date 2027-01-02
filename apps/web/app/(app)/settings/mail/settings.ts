import {
  mailDeliveryActions,
  mailSenderRows,
  readMailPassword,
  type Db,
  type MailFailure,
  type MailPurpose,
} from "@niho-finance/db";
import { appEnv } from "@/lib/env";
import { mailSources, mailSource, type MailSource } from "@/lib/mail/source";
import { mailFailureText } from "@/lib/mail/failure";
import { timestampConfig } from "@/lib/timestamp/config";

type Row = Awaited<ReturnType<typeof mailSenderRows>>[number];
const alerts: Record<string, string> = {
  auth: "送信を止めています。利用者名かパスワードが 3 回続けて断られました。設定を直して、試しに送ってください。",
  restored: "控えから復元したため、送信を止めています。試しに送ってください。",
  unreadable:
    "送信を止めています。保存したパスワードを読めないため、入れ直して試しに送ってください。",
};

export async function mailSummary(db: Db) {
  const rows = await mailSenderRows(db);
  const { customer, internal, status } = await mailSources(db, rows);
  if (status.stopped.length) return "停止中";
  if (rows.some((row) => row.status === "candidate")) return "確認待ち";
  const active =
    rows.find((row) => row.status === "active" && row.purpose === "customer") ??
    rows.find((row) => row.status === "active");
  if (active && (customer.mode === "smtp" || internal.mode === "smtp")) return active.fromAddress;
  return customer.mode === "smtp" ? "配備の設定" : "未設定";
}

function sender(row: Row) {
  return row.fromName ? row.fromName + " <" + row.fromAddress + ">" : row.fromAddress;
}

function group(rows: Row[], purpose: MailPurpose, source: MailSource, deploy: boolean) {
  const candidate = rows.find((row) => row.purpose === purpose && row.status === "candidate");
  const active = rows.find((row) => row.purpose === purpose && row.status === "active");
  const saved = candidate ?? active;
  const current = source.mode === "smtp" || source.mode === "stopped" ? source.row : undefined;
  return {
    purpose,
    alert: source.mode === "stopped" ? alerts[source.reason] : null,
    state:
      source.mode === "stopped"
        ? "停止中"
        : current
          ? "有効"
          : source.mode === "smtp"
            ? "配備の設定を使用中"
            : "未設定",
    from: current
      ? sender(current)
      : source.mode === "smtp" && typeof source.from === "string"
        ? source.from
        : null,
    server: current ? current.host + ":" + current.port : null,
    activeId: active?.id,
    candidate: candidate
      ? {
          id: candidate.id,
          to: candidate.testTo,
          at: candidate.testedAt,
          from: sender(candidate),
          sent: candidate.testResult === "sent",
          error: !candidate.testResult
            ? "試しの送信の結果がありません。もう一度送ってください"
            : candidate.testResult === "sent"
              ? null
              : mailFailureText(candidate.testResult as MailFailure, candidate.kind),
        }
      : null,
    saved: saved
      ? {
          kind: saved.kind,
          host: saved.host,
          port: saved.port,
          username: saved.username,
          fromName: saved.fromName,
          fromAddress: saved.fromAddress,
          canReuse: Boolean(readMailPassword(saved)),
        }
      : null,
    removal:
      purpose === "internal"
        ? "取引先へ送るメールと同じ設定で送るようになります"
        : deploy
          ? "配備の設定で送るようになります"
          : "メールを送れなくなります",
  };
}
export type SenderGroup = ReturnType<typeof group>;

export async function mailSettings(db: Db) {
  const env = appEnv();
  const rows = await mailSenderRows(db);
  const { customer, internal, status } = await mailSources(db, rows);
  const deploy = (await mailSource("customer", { db, env, rows: [] })).mode === "smtp";
  const held = await mailDeliveryActions(db, "owner", status);
  return {
    logOnly: env.NIHO_FINANCE_MAIL === "log",
    timestamp: Boolean(timestampConfig()),
    customer: group(rows, "customer", customer, deploy),
    internal: group(rows, "internal", internal, deploy),
    held: held
      .filter((item) => item.key.startsWith("mail-held:"))
      .map((item) => ({ title: item.title, href: item.href!, detail: item.detail })),
  };
}
