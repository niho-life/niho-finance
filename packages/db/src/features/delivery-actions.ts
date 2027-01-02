import { customerMailReturns } from "../customer-mail-delivery";
import type { Db } from "../audit";

import { fromDbDate, todayInJapan } from "../dates";

import { canResolveReceiptMail } from "../receipt-delivery";

import type { ActionItem } from "../action-center";

export async function deliveryActions(db: Db) {
  const items: ActionItem[] = [];
  for (const notice of await customerMailReturns(db)) {
    const target = notice.target;
    items.push({
      key: `customer-mail:${notice.id}`,
      category: "sales",
      kind: "problem",
      salesDocumentType: notice.docType,
      date: todayInJapan(notice.at),
      title: notice.title,
      detail: notice.detail,
      status: notice.number,
      tone: "warn",
      label: "書類を開く",
      href:
        "invoiceId" in target
          ? `/invoices/${target.invoiceId}`
          : `/sales/receipts/${target.receiptId}`,
    });
  }
  const sendFailures = await db.documentMailSchedule.findMany({
    where: {
      status: "failed",
      OR: [
        {
          invoice: {
            status: { in: ["issued", "paid"] },
            sentAt: null,
            mailSchedules: { none: { status: { in: ["pending", "processing", "sent"] } } },
          },
        },
        {
          receipt: {
            voidedAt: null,
            OR: [{ delivery: null }, { delivery: { sentAt: null } }],
            mailSchedules: { none: { status: { in: ["pending", "processing", "sent"] } } },
          },
        },
      ],
    },
    select: {
      id: true,
      scheduledAt: true,
      invoice: { select: { id: true, docType: true, number: true, title: true } },
      receipt: { select: { id: true, number: true } },
    },
    orderBy: { scheduledAt: "desc" },
  });
  const seen = new Set<string>();
  for (const failure of sendFailures) {
    const document = failure.invoice ?? failure.receipt;
    if (!document || seen.has(document.id)) continue;
    const latest = await db.documentMailSchedule.findFirst({
      where: failure.invoice ? { invoiceId: document.id } : { receiptId: document.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (latest?.id !== failure.id) continue;
    seen.add(document.id);
    items.push({
      key: `document-send:${failure.id}`,
      category: "sales",
      kind: "problem",
      salesDocumentType: failure.invoice?.docType ?? "receipt",
      date: todayInJapan(failure.scheduledAt),
      title: failure.invoice?.title || document.number,
      status: "予約した送付に失敗",
      tone: "warn",
      label: "送付結果を確認",
      href: failure.invoice ? `/invoices/${document.id}` : `/sales/receipts/${document.id}`,
    });
  }
  const unsentReceipts = await db.receipt.findMany({
    where: {
      voidedAt: null,
      OR: [{ delivery: null }, { delivery: { sentAt: null } }],
      mailSchedules: { none: { status: { in: ["pending", "processing", "sent"] } } },
    },
    select: {
      id: true,
      issueDate: true,
      amount: true,
      number: true,
      delivery: { select: { status: true, attemptedAt: true } },
    },
  });
  for (const receipt of unsentReceipts) {
    const needsResultCheck = canResolveReceiptMail(receipt.delivery);
    if (seen.has(receipt.id) || (receipt.delivery?.status === "processing" && !needsResultCheck))
      continue;
    items.push({
      key: `receipt:${receipt.id}`,
      kind: "invoice",
      salesDocumentType: "receipt",
      category: "sales",
      date: fromDbDate(receipt.issueDate),
      title: receipt.number,
      amount: receipt.amount,
      status: needsResultCheck ? "結果確認中" : "送付待ち",
      label: needsResultCheck ? "送付結果を確認" : "送付を確認",
      href: `/sales/receipts/${receipt.id}`,
    });
  }
  return items;
}
