import { DEFAULT_BRAND_NAME, getBranding, getPrismaClient } from "@niho-finance/db";
import { recordMailAuth, type Db } from "@niho-finance/db";
import { mailSource, mailSources, stoppedMail, type MailSource } from "./source";
import { classifyMailFailure, mailFailureText } from "./failure";
export { mailSource, invoiceSenderReady, stoppedMail } from "./source";
import { appEnv } from "../env";
import { logEvent } from "../log";
import { sendSmtp, verifySmtp } from "./smtp";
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

export async function mailRecipients(env: MailEnv, db?: Db) {
  if (env.NIHO_FINANCE_MAIL_TO?.length) return env.NIHO_FINANCE_MAIL_TO;
  const owners = await (db ?? getPrismaClient()).user.findMany({
    where: { role: "owner", isActive: true },
    select: { email: true },
  });
  return owners.map((owner) => owner.email);
}

async function countAuth(source: MailSource, success: boolean) {
  if (source.mode === "smtp" && source.row?.status === "active" && source.db) {
    await recordMailAuth(source.db, source.row.id, success).catch(() =>
      logEvent("ERROR", "mail.auth_record_failed", { count: 1 }),
    );
  }
}

async function failureResult(
  source: MailSource,
  error: unknown,
  track = false,
): Promise<MailResult> {
  if (source.mode === "smtp" && source.row) {
    const category = classifyMailFailure(error);
    if (category === "auth") await countAuth(source, false);
    const deliveryFailure = category === "blocked" ? "before_smtp" : smtpFailure(error);
    return {
      ok: false,
      category,
      error: mailFailureText(category, source.row.kind),
      ...(track && { deliveryFailure }),
    };
  }
  if (track)
    return {
      ok: false,
      error: "メールの送付結果を確認してください",
      deliveryFailure: smtpFailure(error),
    };
  const message = errorMessage(error);
  const password = source.mode === "smtp" ? source.settings.password : "";
  const unsafe =
    password &&
    (message.includes(password) ||
      message.includes(Buffer.from(password).toString("base64")) ||
      (error && typeof error === "object" && "response" in error));
  return { ok: false, error: unsafe ? "メールの送付結果を確認してください" : message };
}

const noRecipients = "メールの宛先がありません（NIHO_FINANCE_MAIL_TO）";

export async function sendMail(
  message: MailMessage,
  settings?: MailEnv,
  resolved?: MailSource,
): Promise<MailResult> {
  const failure = (error: string) => ({
    ok: false as const,
    error,
    ...(message.trackDelivery && { deliveryFailure: "before_smtp" as const }),
  });

  try {
    const env = settings ?? appEnv();
    const source = resolved ?? (await mailSource(message.purpose, { env }));
    if (source.mode === "stopped") return { ...failure(stoppedMail), category: "stopped" };
    const to = message.to ?? (await mailRecipients(env));
    if (!to.length) return failure(noRecipients);
    const subject =
      message.prefixSubject === false
        ? message.subject
        : `[${(await getBranding(getPrismaClient())).name}] ${message.subject}`;
    const attachments = message.attachments ?? [];
    if (source.mode === "log") {
      logEvent("INFO", "mail.logged", {
        recipients: to.length,
        copies: message.cc?.length ?? 0,
        bytes: Buffer.byteLength(message.text, "utf8"),
        attachments: attachments.length,
      });
      return { ok: true, transport: "log", messageId: null };
    }
    if (source.mode === "missing") return failure(source.error);
    const sent = await sendSmtp(source.settings, {
      from: source.from,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.headers ? { headers: message.headers } : {}),
      to,
      ...(message.cc?.length ? { cc: message.cc } : {}),
      subject,
      text: message.text,
      attachments,
      ...(message.trackDelivery ? { trackDelivery: true } : {}),
    }).then(
      (messageId) => ({ ok: true as const, transport: "smtp" as const, messageId }),
      (error) => failureResult(source, error, message.trackDelivery),
    );
    if (!sent.ok) return sent;
    await countAuth(source, true);
    return sent;
  } catch {
    return failure("メールの送付結果を確認してください");
  }
}

export async function checkMail(
  settings?: MailEnv,
  db?: Db,
  customerOnly = false,
): Promise<MailCheckResult> {
  try {
    const env = settings ?? appEnv();
    if (!customerOnly && !(await mailRecipients(env, db)).length)
      return { ok: false, error: noRecipients };
    const { internal, customer } = await mailSources(db ?? getPrismaClient(), undefined, env);
    let failure: MailCheckResult | undefined;
    for (const source of customerOnly ? [customer] : [internal, customer]) {
      if (
        source === customer &&
        (!("row" in source) ||
          !source.row ||
          ("row" in internal && internal.row?.id === source.row.id))
      )
        continue;
      if (source.mode === "log") continue;
      if (source.mode === "stopped")
        failure ??= { ok: false, error: stoppedMail, category: "stopped" };
      else if (source.mode === "missing") failure ??= { ok: false, error: source.error };
      else {
        try {
          await verifySmtp(source.settings);
          await countAuth(source, true);
        } catch (error) {
          const result = await failureResult(source, error);
          if (!result.ok) failure ??= result;
        }
      }
    }
    return failure ?? { ok: true, transport: internal.mode === "log" ? "log" : "smtp" };
  } catch {
    return { ok: false, error: "メールの送付結果を確認してください" };
  }
}
