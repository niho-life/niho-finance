import { expenseTaxRate, type CalendarDate } from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { getCompanyFeatures } from "./company-features";
import { fromDbDate, toDbDate } from "./dates";
import { lockAvailableEvidence } from "./entries";
import { SettingsError } from "./errors";
import { resolveExpenseItem } from "./expense-items";
import {
  checkReportUse,
  expensePostingTaxes,
  lineSchema,
  type ExpenseReportActor,
} from "./expense-reports";
import { requireExpenseUser } from "./expense-approver";
import { newId } from "./ids";
import type { Prisma } from "./prisma";
import { runInTransaction } from "./transaction";

export async function cardWallets(db: Db) {
  return db.wallet.findMany({
    where: { kind: "card", isActive: true },
    select: { id: true },
    take: 2,
  });
}

export function submitCardReceipt(db: Db, input: unknown, actor: ExpenseReportActor) {
  return runInTransaction(db, async (tx) => {
    await requireExpenseUser(tx, actor);
    if (!(await getCompanyFeatures(tx)).expenseRequests)
      throw new SettingsError("経費の申請を利用できません");
    if (!(await cardWallets(tx)).length) throw new SettingsError("有効なカード口座がありません");
    const line = lineSchema.parse(input);
    const { documentId, spentOn, itemId, description } = line;
    if (!documentId || line.transport || line.distance || line.taxOverride)
      throw new SettingsError("領収書と明細を確認してください");
    await lockAvailableEvidence(tx, documentId, true, undefined, true);
    const document = await tx.document.findFirst({
      where: {
        id: documentId,
        kind: "receipt",
        source: { in: ["upload", "camera"] },
        uploadedBy: actor.email,
        OR: [{ expenseUploaderId: actor.id }, { expenseUploaderId: null }],
        mailAttachmentOnly: false,
        splitParentId: null,
        links: {
          none: {
            OR: [
              { invoiceId: { not: null } },
              { walletTransaction: { status: "registered", cancelledAt: null } },
            ],
          },
        },
        evidenceFollowUps: { none: {} },
        expenseWaits: { none: { status: { in: ["waiting", "matched"] } } },
        paymentRequests: { none: { status: { notIn: ["void", "rejected"] } } },
      },
      select: { id: true },
    });
    if (!document) throw new SettingsError("提出できる領収書を選んでください");
    await checkReportUse(tx, [documentId], null);
    if (await tx.expenseDraftEvidence.count({ where: { documentId, report: { status: "draft" } } }))
      throw new SettingsError("この証憑は立替の申請で使われています");
    const item = await resolveExpenseItem(tx, itemId);
    if (item.unitPriceTenths) throw new SettingsError("金額を入力する種類を選んでください");
    const base = expenseTaxRate(item.taxCategoryCode);
    const taxRate = line.taxRate ?? base;
    if ((base === "none") !== (taxRate === "none"))
      throw new SettingsError("税率を確認してください");
    const row = await tx.cardReceipt.create({
      data: {
        id: newId(),
        documentId,
        submitterId: actor.id,
        itemId,
        itemName: item.name,
        spentOn: toDbDate(spentOn),
        description,
        amount: BigInt(line.amount),
        taxRate,
        registration: line.registration ?? "unknown",
        registrationNumber: line.registrationNumber,
      },
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "card_receipt",
      entityId: row.id,
      action: "card_receipt.submit",
      after: row,
    });
    return row.id;
  });
}

const evidence = {
  status: true,
  expenseDecision: true,
  evidenceDisposition: true,
  links: {
    where: { OR: [{ journalEntryId: { not: null } }, { walletTransactionId: { not: null } }] },
    select: {
      journalEntry: { select: { status: true } },
      walletTransaction: { select: { journalEntry: { select: { status: true } } } },
    },
  },
  expenseWaits: { select: { journalEntry: { select: { status: true } } } },
  payableEntry: { select: { status: true } },
} satisfies Prisma.DocumentSelect;

export async function listCardReceipts(db: Db, actor: ExpenseReportActor) {
  const rows = await db.cardReceipt.findMany({
    where: { submitterId: actor.id },
    orderBy: { submittedAt: "desc" },
    include: { document: { select: evidence } },
  });
  return rows.map(({ document, ...row }) => {
    const registered =
      document.links.some(
        (link) =>
          link.journalEntry?.status === "posted" ||
          link.walletTransaction?.journalEntry?.status === "posted",
      ) ||
      document.expenseWaits.some((wait) => wait.journalEntry?.status === "posted") ||
      document.payableEntry?.status === "posted";
    const excluded =
      document.status === "voided" ||
      document.expenseDecision === false ||
      (document.evidenceDisposition === "non_transaction" && !document.expenseDecision);
    const label =
      row.status === "withdrawn"
        ? "取下げ済み"
        : excluded
          ? "対象外"
          : registered
            ? "登録済み"
            : "提出済み";
    return {
      ...row,
      label,
      canWithdraw:
        label === "提出済み" &&
        !document.links.length &&
        !document.expenseWaits.length &&
        !document.payableEntry,
    };
  });
}

export function withdrawCardReceipt(db: Db, id: string, actor: ExpenseReportActor) {
  return runInTransaction(db, async (tx) => {
    await requireExpenseUser(tx, actor);
    const row = await tx.cardReceipt.findFirst({
      where: { id, submitterId: actor.id, status: "submitted" },
    });
    if (!row) throw new SettingsError("提出済みの領収書を選んでください");
    await tx.$queryRaw`SELECT id FROM document WHERE id = ${row.documentId} FOR UPDATE`;
    const available = await tx.document.findFirst({
      where: {
        id: row.documentId,
        status: { not: "voided" },
        OR: [{ expenseDecision: null }, { expenseDecision: true }],
        expenseWaits: { none: {} },
        links: { none: {} },
        payableEntryId: null,
      },
    });
    if (!available) throw new SettingsError("この領収書は取り下げられません");
    const after = await tx.cardReceipt.update({
      where: { id, status: "submitted" },
      data: { status: "withdrawn", withdrawnAt: new Date() },
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "card_receipt",
      entityId: id,
      action: "card_receipt.withdraw",
      before: row,
      after,
    });
  });
}

export interface CardReceiptDefaults {
  date: CalendarDate;
  amount: bigint;
  description: string;
  submitter: string;
  registrationNumber: string | null;
  registration: string;
  accountId?: string;
  taxCategoryCode?: string;
  walletId?: string;
}

export async function loadCardReceiptDefaults(db: Db, ids: string[]) {
  const result = new Map<string, CardReceiptDefaults>();
  if (!ids.length) return result;
  const rows = await db.cardReceipt.findMany({
    where: { documentId: { in: ids }, status: "submitted" },
    include: { submitter: { select: { name: true } } },
  });
  if (!rows.length) return result;
  const [taxes, wallets] = await Promise.all([
    expensePostingTaxes(
      db,
      rows.map((row) =>
        lineSchema.parse({
          ...row,
          spentOn: fromDbDate(row.spentOn),
          amount: row.amount.toString(),
        }),
      ),
    ),
    cardWallets(db),
  ]);
  rows.forEach((row, index) => {
    const tax = taxes[index];
    result.set(row.documentId, {
      date: fromDbDate(row.spentOn),
      amount: row.amount,
      description: row.description,
      submitter: row.submitter.name ?? "名前未登録",
      registration: row.registration,
      registrationNumber: row.registrationNumber,
      accountId: tax?.mapping?.accountId,
      taxCategoryCode: tax?.selected?.code,
      walletId: wallets.length === 1 ? wallets[0]?.id : undefined,
    });
  });
  return result;
}
