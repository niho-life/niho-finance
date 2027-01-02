import {
  getPrismaClient,
  mailSenderRows,
  readMailPassword,
  type Db,
  type MailPurpose,
} from "@niho-finance/db";
import { appEnv } from "../env";
import type { MailEnv } from "./types";
import type { SmtpSettings } from "./smtp";

type Row = Awaited<ReturnType<typeof mailSenderRows>>[number];
type SmtpConfig = { ok: true; from: string; settings: SmtpSettings } | { ok: false; error: string };
/** The SMTP settings, or which of them are missing (names only, never values). */
function smtpConfig(env: MailEnv): SmtpConfig {
  const from = env.NIHO_FINANCE_MAIL_FROM;
  const user = env.NIHO_FINANCE_SMTP_USER;
  const password = env.NIHO_FINANCE_SMTP_PASSWORD;
  if (!from || !user || !password) {
    const missing = [
      from ? null : "NIHO_FINANCE_MAIL_FROM",
      user ? null : "NIHO_FINANCE_SMTP_USER",
      password ? null : "NIHO_FINANCE_SMTP_PASSWORD",
    ].filter((name) => name !== null);
    return { ok: false, error: `SMTP の設定が足りません（${missing.join("、")}）` };
  }
  return {
    ok: true,
    from,
    settings: {
      host: env.NIHO_FINANCE_SMTP_HOST,
      port: env.NIHO_FINANCE_SMTP_PORT,
      user,
      password,
    },
  };
}

export const stoppedMail = "送信メールが止まっています。管理者に連絡してください";
export type MailSource =
  | { mode: "log" }
  | { mode: "missing"; error: string }
  | { mode: "stopped"; row: Row; reason: string }
  | {
      mode: "smtp";
      row?: Row;
      from: string | { name: string; address: string };
      settings: SmtpSettings;
      db?: Db;
    };

export async function mailSource(
  purpose: MailPurpose = "internal",
  options: {
    db?: Db;
    env?: MailEnv;
    rows?: Row[];
    test?: Row;
  } = {},
): Promise<MailSource> {
  const env = options.env ?? appEnv();
  if (env.NIHO_FINANCE_MAIL === "log") return { mode: "log" };
  const db = options.db ?? getPrismaClient();
  const active = (options.rows ?? (options.test ? [] : await mailSenderRows(db))).filter(
    (row) => row.status === "active",
  );
  const row =
    options.test ??
    active.find((row) => row.purpose === purpose) ??
    (purpose === "internal" ? active.find((row) => row.purpose === "customer") : undefined);
  if (row) {
    const password = readMailPassword(row);
    if (row.stoppedAt || !password)
      return { mode: "stopped", row, reason: row.stopReason ?? "unreadable" };
    return {
      mode: "smtp",
      row,
      db,
      from: { name: row.fromName, address: row.fromAddress },
      settings: { host: row.host, port: row.port, user: row.username, password, managed: true },
    };
  }
  if (env.NIHO_FINANCE_MAIL !== "smtp") return { mode: "log" };
  const config = smtpConfig(env);
  return config.ok
    ? { mode: "smtp", from: config.from, settings: config.settings }
    : { mode: "missing", error: config.error };
}

export async function mailSources(db: Db, rows?: Row[], env: MailEnv = appEnv()) {
  const snapshot = rows ?? (env.NIHO_FINANCE_MAIL === "log" ? [] : await mailSenderRows(db));
  const customer = await mailSource("customer", { db, rows: snapshot, env });
  const internal = await mailSource("internal", { db, rows: snapshot, env });
  const stopped = [customer, internal].flatMap((source) =>
    source.mode === "stopped" ? [{ id: source.row.id, purpose: source.row.purpose }] : [],
  );
  const status = {
    stopped: stopped.filter(
      (row, index) => stopped.findIndex((item) => item.id === row.id) === index,
    ),
    customerReady: customer.mode === "smtp",
    customerStopped: customer.mode === "stopped",
  };
  return { customer, internal, status };
}

export async function invoiceSenderReady(db?: Db) {
  return (await mailSource("customer", { db })).mode === "smtp";
}
