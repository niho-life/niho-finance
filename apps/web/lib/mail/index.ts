import { DEFAULT_BRAND_NAME, getBranding, getPrismaClient } from "@niho-finance/db";
import { appEnv } from "../env";
import { logEvent } from "../log";
import { sendSmtp, verifySmtp, type SmtpSettings } from "./smtp";
import type {
  MailCheckResult,
  MailDeliveryFailure,
  MailEnv,
  MailMessage,
  MailResult,
} from "./types";

export type {
  MailAttachment,
  MailCheckResult,
  MailEnv,
  MailMessage,
  MailResult,
  MailTransport,
} from "./types";

export const MAIL_SUBJECT_PREFIX = `[${DEFAULT_BRAND_NAME}] `;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Only a refusal before delivery or an explicit negative SMTP response is safe to retry. */
function smtpFailure(error: unknown): MailDeliveryFailure {
  if (!error || typeof error !== "object") return "smtp_unknown";
  const { code, command, responseCode } = error as {
    code?: unknown;
    command?: unknown;
    responseCode?: unknown;
  };
  if (code === "EAUTH" || code === "EDNS" || code === "EENVELOPE") return "smtp_rejected";
  if (
    typeof responseCode === "number" &&
    responseCode >= 400 &&
    responseCode < 600 &&
    (command === "MAIL FROM" || command === "RCPT TO" || command === "DATA")
  ) {
    return "smtp_rejected";
  }
  return "smtp_unknown";
}

type SmtpConfig = { ok: true; from: string; settings: SmtpSettings } | { ok: false; error: string };

/** Whether a mail can be sent from here: 定期請求 may choose 発行・送付 (18 §14.4). */
export function invoiceSenderReady(): boolean {
  const env = appEnv();
  return env.NIHO_FINANCE_MAIL === "smtp" && smtpConfig(env).ok;
}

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

/**
 * Sends a plain-text mail (deadline notices, invoices) through `NIHO_FINANCE_MAIL`: `log` only
 * logs it (`mail.logged`), `smtp` sends it. Never throws: a failure comes back as `{ ok: false }`
 * with what is wrong (setting names, never their values). `settings` defaults to `appEnv()`.
 */
export async function sendMail(message: MailMessage, settings?: MailEnv): Promise<MailResult> {
  const failure = (error: string, deliveryFailure: MailDeliveryFailure): MailResult =>
    message.trackDelivery ? { ok: false, error, deliveryFailure } : { ok: false, error };
  let smtpStarted = false;
  try {
    const env = settings ?? appEnv();
    const to = message.to ?? env.NIHO_FINANCE_MAIL_TO;
    if (to.length === 0) {
      return failure("メールの宛先がありません（NIHO_FINANCE_MAIL_TO）", "before_smtp");
    }
    const subject =
      message.prefixSubject === false
        ? message.subject
        : `[${(await getBranding(getPrismaClient())).name}] ${message.subject}`;
    const attachments = message.attachments ?? [];

    if (env.NIHO_FINANCE_MAIL === "log") {
      logEvent("INFO", "mail.logged", {
        to,
        ...(message.cc?.length ? { cc: message.cc } : {}),
        subject,
        bytes: Buffer.byteLength(message.text, "utf8"),
        attachments: attachments.map((attachment) => ({
          filename: attachment.filename,
          bytes: Buffer.byteLength(attachment.content),
        })),
      });
      return { ok: true, transport: "log", messageId: null };
    }

    const config = smtpConfig(env);
    if (!config.ok) return failure(config.error, "before_smtp");
    smtpStarted = true;
    const messageId = await sendSmtp(config.settings, {
      from: config.from,
      to,
      ...(message.cc?.length ? { cc: message.cc } : {}),
      subject,
      text: message.text,
      attachments,
      ...(message.trackDelivery ? { trackDelivery: true } : {}),
    });
    return { ok: true, transport: "smtp", messageId };
  } catch (error) {
    if (!message.trackDelivery) return { ok: false, error: errorMessage(error) };
    const reason = smtpStarted ? smtpFailure(error) : "before_smtp";
    return failure("メールの送付結果を確認してください", reason);
  }
}

/**
 * Checks that mail can go out without sending any: the recipients are set and, with `smtp`, the
 * server accepts the login. The daily calendar job runs it on days without a notice, so a revoked
 * app password fails the job (and alerts) before a deadline mail is due. Never throws.
 */
export async function checkMail(settings?: MailEnv): Promise<MailCheckResult> {
  try {
    const env = settings ?? appEnv();
    if (env.NIHO_FINANCE_MAIL_TO.length === 0) {
      return { ok: false, error: "メールの宛先がありません（NIHO_FINANCE_MAIL_TO）" };
    }
    if (env.NIHO_FINANCE_MAIL === "log") return { ok: true, transport: "log" };
    const config = smtpConfig(env);
    if (!config.ok) return config;
    await verifySmtp(config.settings);
    return { ok: true, transport: "smtp" };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}
