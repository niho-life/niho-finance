import { isIP } from "node:net";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { personalDataCipher } from "./crypto";
import { SettingsError } from "./errors";
import type { MailSender } from "./prisma";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

export type MailPurpose = "customer" | "internal";
export type MailFailure =
  "blocked" | "connection" | "certificate" | "tls" | "auth" | "limit" | "sender" | "other";
export const blockedMailHost =
  "このサーバーの名前は使えません。インターネットにあるメールサーバーの名前を入れてください";
const changed = "設定が変わりました。画面を読み込み直してください";
const needsPassword = "パスワードを入れてください";
const keyError = "個人情報の鍵を設定してから、もう一度試してください";

function purpose(value: unknown): MailPurpose {
  if (value === "customer" || value === "internal") return value;
  throw new SettingsError(changed);
}

export function readMailSenderForm(form: FormData) {
  const field = (key: string) => {
    const value = form.get(key) ?? "";
    if (typeof value !== "string" || /[\p{Cc}\u2028\u2029]/u.test(value))
      throw new SettingsError("入力内容を確認してください");
    return value;
  };
  const kind = field("kind");
  if (kind !== "google" && kind !== "smtp") throw new SettingsError("使うメールを選んでください");
  const google = kind === "google";
  const host = google ? "smtp.gmail.com" : field("host").toLowerCase();
  if (/(^|\.)(office365|outlook)\.com$/.test(host))
    throw new SettingsError("Microsoft 365 のメールは、まだ設定できません");
  if (
    isIP(host) ||
    host.length > 253 ||
    !host.includes(".") ||
    /(^|\.)(localhost|local|internal)$/.test(host) ||
    host.split(".").some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    URL.parse("https://" + host)?.hostname !== host
  )
    throw new SettingsError(blockedMailHost);
  const port = google ? "465" : field("port");
  if (port !== "465" && port !== "587") throw new SettingsError("ポートを選んでください");
  const username = field("username").trim();
  if (!username || username.length > 254 || (google && !z.email().safeParse(username).success))
    throw new SettingsError("利用者名を確認してください");
  const fromName = field("fromName").trim();
  if (fromName.length > 60) throw new SettingsError("差出人の名前を確認してください");
  const fromAddress = field("fromAddress").trim() || (google ? username : "");
  if (fromAddress.length > 254 || !z.email().safeParse(fromAddress).success)
    throw new SettingsError("差出人のアドレスを確認してください");
  const password = field("password");
  return {
    data: {
      purpose: purpose(field("purpose")),
      kind,
      host,
      port: Number(port),
      username,
      fromName,
      fromAddress,
    },
    password: google ? password.replace(/\s/g, "") : password,
  };
}

async function company(db: Db) {
  return db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, mailSenders: true },
  });
}

export async function mailSenderRows(db: Db) {
  return (await company(db))?.mailSenders ?? [];
}

function target(id: string) {
  return { field: "mail_sender" as const, id };
}
export function readMailPassword(row: MailSender) {
  try {
    return personalDataCipher().decrypt(row.passwordCipher, target(row.id));
  } catch {
    return null;
  }
}

function audit(tx: Tx, row: MailSender, actor: string, action: string, passwordChanged = false) {
  const { purpose, kind, host, port, fromAddress } = row;
  return appendAuditLog(tx, {
    actor,
    entity: "company",
    entityId: row.companyId,
    action: "company.mail." + action,
    after: { purpose, kind, host, port, fromAddress, passwordChanged },
  });
}

async function locked(tx: Tx) {
  await lockSettings(tx, "mailSender");
  const row = await company(tx);
  if (!row) throw new SettingsError("会社情報を確認してください");
  return row;
}

export async function saveMailCandidate(db: Db, form: FormData, actor: string) {
  const { data, password } = readMailSenderForm(form);
  const id = randomUUID();
  return runInTransaction(db, async (tx) => {
    const { id: companyId, mailSenders } = await locked(tx);
    const rows = mailSenders.filter((row) => row.purpose === data.purpose);
    const candidate = rows.find((row) => row.status === "candidate");
    const previous = candidate ?? rows.find((row) => row.status === "active");
    let cipher;
    try {
      cipher = personalDataCipher();
    } catch {
      throw new SettingsError(keyError);
    }
    const saved =
      previous && previous.host === data.host && previous.username === data.username
        ? readMailPassword(previous)
        : null;
    const secret = password || saved;
    if (!secret) throw new SettingsError(needsPassword);
    if (candidate) await tx.mailSender.delete({ where: { id: candidate.id } });
    const row = await tx.mailSender.create({
      data: {
        ...data,
        status: "candidate",
        companyId,
        id,
        testTo: actor,
        passwordCipher: cipher.encrypt(secret, target(id)),
      },
    });
    await audit(tx, row, actor, "save", secret !== saved);
    return row;
  });
}

export async function recordMailTest(db: Db, id: string, result: "sent" | MailFailure) {
  const updated = await db.mailSender.updateMany({
    where: { id, status: "candidate", testResult: null },
    data: { testResult: result, testedAt: new Date() },
  });
  if (!updated.count) throw new SettingsError(changed);
}

export async function changeMailSender(
  db: Db,
  operation: "activate" | "cancel" | "delete",
  value: string,
  id: string,
  actor: string,
) {
  const use = purpose(value);
  return runInTransaction(db, async (tx) => {
    const { mailSenders } = await locked(tx);
    const rows = mailSenders.filter((row) => row.purpose === use);
    const current = rows.find((row) => row.id === id);
    if (!current || (operation !== "delete" && current.status !== "candidate"))
      throw new SettingsError(changed);
    if (operation === "activate") {
      if (current.testResult !== "sent") throw new SettingsError(changed);
      if (current.testTo !== actor)
        throw new SettingsError("試しのメールを受け取った人が切り替えてください");
      if (!readMailPassword(current)) throw new SettingsError(needsPassword);
    }
    const remove = rows.filter(
      (row) =>
        operation === "delete" ||
        (operation === "cancel" ? row === current : row.status === "active"),
    );
    await tx.mailSender.deleteMany({ where: { id: { in: remove.map((row) => row.id) } } });
    if (operation === "activate")
      await tx.mailSender.update({
        where: { id },
        data: { status: "active", authFailures: 0, stoppedAt: null, stopReason: null },
      });
    await audit(tx, current, actor, operation);
  });
}

export async function recordMailAuth(db: Db, id: string, success: boolean) {
  return runInTransaction(db, async (tx) => {
    if (success) {
      await tx.mailSender.updateMany({
        where: { id, status: "active", stoppedAt: null, authFailures: { gt: 0 } },
        data: { authFailures: 0 },
      });
      return;
    }
    const [result] = await tx.$queryRaw<{ stopped: boolean }[]>`
    UPDATE mail_sender SET auth_failures=auth_failures+1, updated_at=now(),
      stopped_at=CASE WHEN auth_failures+1>=3 THEN now() END,
      stop_reason=CASE WHEN auth_failures+1>=3 THEN 'auth' END
    WHERE id=${id}::uuid AND status='active' AND stopped_at IS NULL
    RETURNING stopped_at IS NOT NULL AS stopped
  `;
    if (result?.stopped)
      await audit(tx, await tx.mailSender.findUniqueOrThrow({ where: { id } }), "system", "stop");
  });
}
