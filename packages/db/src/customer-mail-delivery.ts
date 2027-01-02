import { randomUUID } from "node:crypto";
import { appendAuditLog, type Db } from "./audit";
import type { DocumentMailTarget } from "./document-mail-attachments";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./journal";
import type { CustomerMailDelivery, Prisma } from "./prisma";
import { MAIL_ADDRESS_PATTERN } from "./schemas/mail";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

export async function customerReplyTo(db: Db) {
  const row = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { customerReplyTo: true },
  });
  return row?.customerReplyTo ?? null;
}

export async function saveCustomerReplyTo(db: Db, value: unknown, { actor }: ActorOptions) {
  const address = typeof value === "string" ? value.trim() : null;
  if (address === null || address.length > 254 || (address && !MAIL_ADDRESS_PATTERN.test(address)))
    throw new SettingsError("返信先のメールアドレスを1件入力してください", {
      field: "customerReplyTo",
    });
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await tx.company.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
    const customerReplyTo = address || null;
    if (company.customerReplyTo === customerReplyTo) return;
    await tx.company.update({ where: { id: company.id }, data: { customerReplyTo } });
    await appendAuditLog(tx, {
      actor,
      entity: "company",
      entityId: company.id,
      action: "company.update",
      before: { customerReplyTo: company.customerReplyTo },
      after: { customerReplyTo },
    });
  });
}

function document(target: DocumentMailTarget) {
  return "invoiceId" in target
    ? { entity: "invoice", entityId: target.invoiceId }
    : { entity: "receipt", entityId: target.receiptId };
}

function targetOf(row: CustomerMailDelivery): DocumentMailTarget {
  return row.invoiceId ? { invoiceId: row.invoiceId } : { receiptId: row.receiptId! };
}

export async function startCustomerDelivery(
  db: Db,
  target: DocumentMailTarget,
  mail: { to: string[]; cc?: string[] },
  { actor }: ActorOptions,
  id: string = randomUUID(),
) {
  await runInTransaction(db, async (tx) => {
    await tx.customerMailDelivery.create({
      data: { id, ...target, to: mail.to, cc: mail.cc ?? [], failedTo: [], reasons: [] },
    });
    await appendAuditLog(tx, {
      ...document(target),
      actor,
      action: "customer_mail.prepare",
      after: { id },
    });
  });
  return id;
}

async function resolvePrevious(
  tx: Tx,
  target: DocumentMailTarget,
  at: Date,
  actor: string,
  except?: string,
) {
  const result = await tx.customerMailDelivery.updateMany({
    where: { ...target, resolvedAt: null, sentAt: { not: null }, id: { not: except } },
    data: { resolvedAt: at },
  });
  if (result.count)
    await appendAuditLog(tx, {
      ...document(target),
      actor,
      action: "customer_mail.resolve",
      after: { count: result.count },
    });
}

export async function finishCustomerDelivery(
  db: Db,
  target: DocumentMailTarget,
  id: string | null,
  messageId: string | null,
  { actor }: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const sentAt = new Date();
    if (id) {
      const updated = await tx.customerMailDelivery.updateMany({
        where: { ...target, id, sentAt: null },
        data: { sentAt, messageId: messageId?.trim().replace(/^<|>$/g, "") || null },
      });
      if (!updated.count) {
        const existing = await tx.customerMailDelivery.findFirst({
          where: { ...target, id, sentAt: { not: null } },
          select: { id: true },
        });
        return !!existing;
      }
      await appendAuditLog(tx, {
        ...document(target),
        actor,
        action: "customer_mail.sent",
        after: { id },
      });
    }
    // A late report for the previous message must not reopen the notice.
    await resolvePrevious(tx, target, sentAt, actor, id ?? undefined);
    return true;
  });
}

export async function recordOtherDelivery(
  db: Db,
  target: DocumentMailTarget,
  { actor }: ActorOptions,
) {
  await runInTransaction(db, async (tx) => {
    await resolvePrevious(tx, target, new Date(), actor);
  });
}

export interface DeliveryReport {
  deliveryId: string | null;
  messageId: string | null;
  recipients: { address: string; status: string; action: string }[];
}

function reason(status: string) {
  if (status.startsWith("5.1.")) return "宛先が見つかりません";
  if (status.startsWith("5.2.")) return "相手の受信箱が受け取れません";
  if (status.startsWith("5.7.")) return "相手のサーバーに断られました";
  return "届きませんでした";
}

export async function recordDeliveryReport(
  db: Db,
  report: DeliveryReport,
  { actor }: ActorOptions,
) {
  const { deliveryId, messageId, recipients } = report;
  const failed = recipients.filter(({ action }) => action.toLowerCase() === "failed");
  if (!failed.length || (!deliveryId && !messageId)) return 0;
  if (deliveryId && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(deliveryId)) return 0;
  return runInTransaction(db, async (tx) => {
    const key = deliveryId ? { id: deliveryId } : { messageId: messageId! };
    const match = await tx.customerMailDelivery.findUnique({ where: key, select: { id: true } });
    if (!match) return 0;
    await tx.$queryRaw`SELECT id FROM customer_mail_delivery WHERE id = ${match.id}::uuid FOR UPDATE`;
    const row = await tx.customerMailDelivery.findUniqueOrThrow({ where: { id: match.id } });
    if (!row.sentAt) return 0;
    const addresses = [...row.to, ...row.cc];
    const failedTo = [...row.failedTo];
    const reasons = [...row.reasons];
    for (const { address, status } of failed) {
      const original = addresses.find((item) => item.toLowerCase() === address.toLowerCase());
      if (!original || failedTo.includes(original)) continue;
      failedTo.push(original);
      reasons.push(reason(status));
    }
    const count = failedTo.length - row.failedTo.length;
    if (count) {
      await tx.customerMailDelivery.update({
        where: { id: row.id },
        data: { failedAt: new Date(), failedTo, reasons },
      });
      await appendAuditLog(tx, {
        ...document(targetOf(row)),
        actor,
        action: "customer_mail.failed",
        after: { count },
      });
    }
    return count;
  });
}

const activeReturn: Prisma.CustomerMailDeliveryWhereInput = {
  failedAt: { not: null },
  resolvedAt: null,
  OR: [{ invoice: { status: { in: ["issued", "sent"] } } }, { receipt: { voidedAt: null } }],
};

export async function customerMailReturns(db: Db, target?: DocumentMailTarget) {
  const rows = await db.customerMailDelivery.findMany({
    where: { ...activeReturn, ...target },
    include: {
      invoice: { select: { number: true, docType: true } },
      receipt: { select: { number: true } },
    },
    orderBy: { failedAt: "desc" },
  });
  return rows.map((row) => {
    const ccOnly = row.failedTo.every((address) => !row.to.includes(address));
    return {
      id: row.id,
      target: targetOf(row),
      number: (row.invoice ?? row.receipt)!.number,
      docType: row.invoice?.docType ?? ("receipt" as const),
      at: row.failedAt!,
      ccOnly,
      to: row.to.join(", "),
      cc: row.cc.join(", "),
      title: ccOnly ? "CC のメールが届いていません" : "メールが届いていません",
      detail: row.failedTo.map((address, index) => `${address} · ${row.reasons[index]}`).join("、"),
    };
  });
}

export async function lastCustomerMailReturn(db: Db) {
  return (await db.customerMailDelivery.aggregate({ _max: { failedAt: true } }))._max.failedAt;
}
