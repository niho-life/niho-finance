import { lookup } from "node:dns/promises";
import { classifyMailFailure } from "./failure";
import { publicAddress } from "../public-address";
import { createTransport } from "nodemailer";
import type { MailAttachment } from "./types";

export interface SmtpSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  managed?: boolean;
}

export interface SmtpMessage {
  from: string | { name: string; address: string };
  to: string[];
  cc?: string[];
  replyTo?: string;
  headers?: Record<string, string>;
  subject: string;
  text: string;
  attachments: MailAttachment[];
  trackDelivery?: boolean;
}

/** TLS from the start on 465, STARTTLS required on other ports; bounded waits. */
async function smtpTransport(settings: SmtpSettings) {
  let host = settings.host;
  if (settings.managed) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS timeout")), 10000);
      }),
    ])
      .catch(() => {
        throw Object.assign(new Error(), { code: "EDNS" });
      })
      .finally(() => clearTimeout(timer));
    if (!addresses.length || !addresses.every(publicAddress))
      throw Object.assign(new Error(), { code: "BLOCKED" });
    host = (addresses.find((item) => item.family === 4) ?? addresses[0]!).address;
  }
  return createTransport(smtpOptions(settings, host));
}

export function smtpOptions(settings: SmtpSettings, host: string) {
  return {
    host,
    ...(settings.managed
      ? {
          servername: settings.host,
          tls: {
            servername: settings.host,
            minVersion: "TLSv1.2" as const,
            rejectUnauthorized: true,
          },
        }
      : {}),
    port: settings.port,
    secure: settings.port === 465,
    requireTLS: settings.port !== 465,
    auth: { user: settings.user, pass: settings.password },
    connectionTimeout: settings.managed ? 10_000 : 30_000,
    greetingTimeout: settings.managed ? 10_000 : 30_000,
    socketTimeout: settings.managed ? 30_000 : 60_000,
  };
}

function safeError(error: unknown, settings: SmtpSettings) {
  if (!settings.managed) return error;
  const { code, command, responseCode } = (error ?? {}) as {
    code?: string;
    command?: string;
    responseCode?: number;
  };
  return Object.assign(new Error("SMTP"), {
    category: classifyMailFailure(error),
    code,
    command,
    responseCode,
  });
}

/** Sends one plain-text message and returns its Message-ID. Throws when the server refuses it. */
export async function sendSmtp(
  settings: SmtpSettings,
  message: SmtpMessage,
): Promise<string | null> {
  const transport = await smtpTransport(settings);
  return deliverSmtp(transport, settings, message);
}

export async function deliverSmtp(
  transport: Awaited<ReturnType<typeof smtpTransport>>,
  settings: SmtpSettings,
  message: SmtpMessage,
) {
  try {
    const info = await transport.sendMail({
      from: message.from,
      to: message.to,
      cc: message.cc,
      replyTo: message.replyTo,
      headers: message.headers,
      subject: message.subject,
      text: message.text,
      attachments: message.attachments.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content,
        ...(attachment.contentType ? { contentType: attachment.contentType } : {}),
      })),
    });
    if (message.trackDelivery && info.rejected.length > 0) {
      throw new Error("一部の宛先の送付結果を確認してください");
    }
    return info.messageId || null;
  } catch (error) {
    throw safeError(error, settings);
  } finally {
    transport.close();
  }
}

/** Connects and logs in without sending anything. Throws when the server refuses the login. */
export async function verifySmtp(settings: SmtpSettings): Promise<void> {
  const transport = await smtpTransport(settings);
  try {
    await transport.verify();
  } catch (error) {
    throw safeError(error, settings);
  } finally {
    transport.close();
  }
}
