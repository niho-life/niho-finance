import { requireBookExpenses } from "./book-expenses";
/** Expenses paid from a company bank/card wallet whose statement has not arrived yet (11 §4.2). */
import { daysBetween, type CalendarDate } from "@niho-finance/ledger";
import type { ExpenseWait, Prisma } from "./prisma";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { lockAvailableEvidence, voidJournalEntryWithOpenDate } from "./entries";
import { submitExpenseClaim } from "./expenses";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  EXPENSE_WAIT_MATCH_DAYS,
  reopenWalletTransaction,
  settleWalletTransactionWithEntry,
} from "./statement-settlement";
import { expenseClaimSubmitSchema, type ExpenseClaimSubmitInput } from "./schemas/expenses";
import { expenseEntrySchema, type SimpleEntryFormInput } from "./schemas/entries";
import { expenseAssetDecisionSchema, type ExpenseAssetDecision } from "./schemas/assets";
import { type ExpenseScheduleInput } from "./schemas/schedules";
import { runInTransaction, type Tx } from "./transaction";

const waitSelect = {
  id: true,
  requestId: true,
  walletId: true,
  spentOn: true,
  amount: true,
  partnerId: true,
  partnerName: true,
  description: true,
  formData: true,
  documentId: true,
  status: true,
  walletTransactionId: true,
  journalEntryId: true,
  matchedAt: true,
  cancelledAt: true,
  cancelReason: true,
  createdAt: true,
  updatedAt: true,
  wallet: { select: { name: true } },
  document: {
    select: {
      originalName: true,
      cardReceipts: {
        where: { status: "submitted" },
        select: { submitter: { select: { name: true } } },
        take: 1,
      },
    },
  },
} satisfies Prisma.ExpenseWaitSelect;

type WaitRow = Prisma.ExpenseWaitGetPayload<{ select: typeof waitSelect }>;

export interface ExpenseWaitCandidate {
  id: string;
  txnDate: CalendarDate;
  description: string;
  amount: string;
  /** A full normalized name match ranks first. Missing names are allowed as weaker suggestions. */
  samePartner: boolean;
}

export interface ExpenseWaitListRow {
  id: string;
  walletId: string;
  walletName: string;
  spentOn: CalendarDate;
  amount: string;
  partnerName: string | null;
  description: string;
  documentId: string | null;
  documentName: string | null;
  submitter?: string;
  candidates: ExpenseWaitCandidate[];
}

export interface ExpenseWaitDraft {
  id: string;
  updatedAt: string;
  requestId: string;
  walletId: string;
  partnerName: string | null;
  documentId: string | null;
  documentName: string | null;
  form: {
    entryDate: CalendarDate;
    description: string;
    accountId: string;
    amount: string;
    taxCategoryCode: string;
    segmentId: string;
    partnerId: string;
    memoTagIds: string[];
    assetDecision?: ExpenseAssetDecision;
    schedule?: ExpenseScheduleInput;
    detailLines: {
      schedule?: ExpenseScheduleInput;
      accountId: string;
      amount: string;
      taxCategoryCode: string;
      segmentId: string;
      memoTagIds: string[];
    }[];
  };
}

export interface MatchedExpenseWait {
  waitId: string;
  statementId: string;
  entry: { id: string; no: number };
  alreadyMatched: boolean;
}

const normalizePartnerName = (value: string | null): string =>
  (value ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ");

function snapshot(
  row: Pick<
    ExpenseWait,
    | "status"
    | "walletId"
    | "spentOn"
    | "amount"
    | "partnerId"
    | "partnerName"
    | "description"
    | "formData"
    | "documentId"
    | "walletTransactionId"
    | "journalEntryId"
  >,
): Record<string, unknown> {
  return {
    status: row.status,
    walletId: row.walletId,
    spentOn: row.spentOn,
    amount: row.amount,
    partnerId: row.partnerId,
    partnerName: row.partnerName,
    description: row.description,
    formData: row.formData,
    documentId: row.documentId,
    walletTransactionId: row.walletTransactionId,
    journalEntryId: row.journalEntryId,
  };
}

function normalizeExpenseForm(input: unknown, walletId: string, documentId: string | null) {
  const expense = expenseEntrySchema.parse(input);
  const decision = expenseAssetDecisionSchema
    .optional()
    .parse(
      input && typeof input === "object" && "assetDecision" in input
        ? input.assetDecision
        : undefined,
    );
  if (expense.timing !== "settled" || expense.counterpart?.kind !== "wallet") {
    throw new SettingsError("支払済みの口座・カードを選んでください", { field: "counterpart" });
  }
  if (expense.counterpart.walletId !== walletId) {
    throw new SettingsError("選んだ口座と支払方法が一致しません。選び直してください", {
      field: "counterpart",
    });
  }
  if (expense.documentId && documentId && expense.documentId !== documentId) {
    throw new SettingsError("選んだ証憑が変わりました。画面を読み込み直してください", {
      field: "documentId",
    });
  }
  const total = expense.amount + expense.detailLines.reduce((sum, line) => sum + line.amount, 0n);
  if (total <= 0n) {
    throw new SettingsError("内訳を含む合計金額を 1 円以上にしてください", { field: "amount" });
  }
  const resolvedDocumentId = documentId ?? expense.documentId ?? null;
  const formData = {
    type: "expense",
    entryDate: expense.entryDate,
    description: expense.description,
    timing: "settled",
    dueDate: "",
    documentId: resolvedDocumentId ?? "",
    counterpart: `wallet:${walletId}`,
    ...(expense.schedule ? { schedule: expense.schedule } : {}),
    detailLines: expense.detailLines.map((line) => ({
      ...(line.schedule ? { schedule: line.schedule } : {}),
      accountId: line.accountId,
      amount: line.amount.toString(),
      taxCategoryCode: line.taxCategoryCode,
      segmentId: line.segmentId ?? "",
      memoTagIds: line.memoTagIds,
    })),
    accountId: expense.accountId,
    amount: expense.amount.toString(),
    taxCategoryCode: expense.taxCategoryCode,
    segmentId: expense.segmentId ?? "",
    partnerId: expense.partnerId ?? "",
    memoTagIds: expense.memoTagIds,
    ...(decision ? { assetDecision: decision } : {}),
  } satisfies Prisma.InputJsonObject;
  return { expense, total, documentId: resolvedDocumentId, formData };
}

async function activeWallet(tx: Tx, walletId: string) {
  const wallet = await tx.wallet.findUnique({
    where: { id: walletId },
    select: { id: true, kind: true, isActive: true },
  });
  if (!wallet || !wallet.isActive || (wallet.kind !== "bank" && wallet.kind !== "card")) {
    throw new SettingsError("有効な会社の口座・カードを選んでください", { field: "walletId" });
  }
  return wallet;
}

export function candidateMatches(
  row: {
    walletId: string;
    spentOn: Date;
    amount: bigint;
    partnerName: string | null;
  },
  line: {
    walletId: string;
    txnDate: Date;
    amount: bigint;
    counterpartyRaw: string | null;
  },
): boolean {
  if (row.walletId !== line.walletId || line.amount !== -row.amount) return false;
  if (
    Math.abs(daysBetween(fromDbDate(row.spentOn), fromDbDate(line.txnDate))) >
    EXPENSE_WAIT_MATCH_DAYS
  ) {
    return false;
  }
  const left = normalizePartnerName(row.partnerName);
  const right = normalizePartnerName(line.counterpartyRaw);
  return left === "" || right === "" || left === right;
}

async function candidatesFor(
  db: Db,
  row: Pick<WaitRow, "id" | "walletId" | "spentOn" | "amount" | "partnerName">,
) {
  const start = toDbDate(fromDbDate(row.spentOn));
  const from = new Date(start);
  from.setUTCDate(from.getUTCDate() - EXPENSE_WAIT_MATCH_DAYS);
  const through = new Date(start);
  through.setUTCDate(through.getUTCDate() + EXPENSE_WAIT_MATCH_DAYS);
  const lines = await db.walletTransaction.findMany({
    where: {
      cancelledAt: null,
      walletId: row.walletId,
      status: "pending",
      amount: -row.amount,
      txnDate: { gte: from, lte: through },
    },
    orderBy: [{ txnDate: "asc" }, { id: "asc" }],
    take: 50,
    select: { id: true, txnDate: true, amount: true, counterpartyRaw: true, descriptionRaw: true },
  });
  const partner = normalizePartnerName(row.partnerName);
  return lines
    .filter((line) => candidateMatches(row, { ...line, walletId: row.walletId }))
    .map((line) => ({
      id: line.id,
      txnDate: fromDbDate(line.txnDate),
      description: line.descriptionRaw,
      amount: (-line.amount).toString(),
      samePartner: partner !== "" && normalizePartnerName(line.counterpartyRaw) === partner,
    }))
    .sort(
      (a, b) =>
        Number(b.samePartner) - Number(a.samePartner) ||
        Math.abs(daysBetween(fromDbDate(row.spentOn), a.txnDate)) -
          Math.abs(daysBetween(fromDbDate(row.spentOn), b.txnDate)),
    );
}

/** Save a no-journal waiting item. `requestId` makes retries update the same row. */
export async function saveExpenseWait(
  db: Db,
  input: {
    requestId: string;
    walletId: string;
    form: unknown;
    partnerName?: string | null;
    documentId?: string | null;
  },
  options: { actor: string },
): Promise<{ id: string; status: "waiting" }> {
  const requestId = input.requestId.trim();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
  ) {
    throw new SettingsError("保存の要求 ID が正しくありません");
  }
  const walletId = input.walletId.trim();
  const requestedDocumentId = input.documentId?.trim() || null;
  const rawName = input.partnerName?.trim() || null;
  if (rawName && rawName.length > 200)
    throw new SettingsError("取引先名は 200 字以内にしてください");
  const values = normalizeExpenseForm(input.form, walletId, requestedDocumentId);
  const documentId = values.documentId;
  return runInTransaction(db, async (tx) => {
    await activeWallet(tx, walletId);
    // Serialize edits from the company-payment form with matching, cancellation and method changes.
    await tx.$queryRaw`SELECT "id" FROM "expense_wait" WHERE "request_id" = ${requestId} FOR UPDATE`;
    const previous = await tx.expenseWait.findUnique({ where: { requestId }, select: waitSelect });
    if (previous && previous.status !== "waiting") {
      throw new SettingsError("この経費はすでに処理済みです。要対応を開き直してください");
    }
    await lockExpenseWaitPeriod(tx, values.expense.entryDate);
    let partnerName = rawName;
    if (values.expense.partnerId) {
      const partner = await tx.partner.findFirst({
        where: { id: values.expense.partnerId, isActive: true },
        select: { name: true },
      });
      if (!partner) throw new SettingsError("有効な取引先を選んでください", { field: "partnerId" });
      partnerName = partner.name;
    }
    if (documentId) {
      await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${documentId} FOR UPDATE`;
      const document = await tx.document.findUnique({
        where: { id: documentId },
        select: {
          status: true,
          payableEntry: { select: { status: true } },
          links: {
            where: {
              OR: [
                { journalEntry: { status: "posted" } },
                { walletTransaction: { cancelledAt: null, status: "registered" } },
                { invoice: { isNot: null } },
              ],
            },
            select: { id: true },
            take: 1,
          },
        },
      });
      if (
        !document ||
        document.status === "voided" ||
        document.payableEntry?.status === "posted" ||
        document.links.length
      ) {
        throw new SettingsError("有効で未登録の証憑を選んでください", { field: "documentId" });
      }
    }
    if (documentId) {
      const used = await tx.expenseWait.findFirst({
        where: {
          documentId,
          status: { in: ["waiting", "matched"] },
          ...(previous ? { id: { not: previous.id } } : {}),
        },
        select: { id: true },
      });
      if (used)
        throw new SettingsError("この証憑は別の待機中経費に使われています", {
          field: "documentId",
        });
    }
    const before = previous ? snapshot(previous) : undefined;
    const row = previous
      ? await tx.expenseWait.update({
          where: { id: previous.id },
          data: {
            walletId,
            spentOn: toDbDate(values.expense.entryDate),
            amount: values.total,
            partnerId: values.expense.partnerId,
            partnerName,
            description: values.expense.description,
            formData: toAuditJson(values.formData),
            documentId,
            updatedAt: new Date(Math.max(Date.now(), previous.updatedAt.getTime() + 1)),
          },
        })
      : await tx.expenseWait.create({
          data: {
            id: newId(),
            requestId,
            walletId,
            spentOn: toDbDate(values.expense.entryDate),
            amount: values.total,
            partnerId: values.expense.partnerId,
            partnerName,
            description: values.expense.description,
            formData: toAuditJson(values.formData),
            documentId,
            createdBy: options.actor,
          },
        });
    const after = snapshot(row);
    if (!previous || JSON.stringify(toAuditJson(before)) !== JSON.stringify(toAuditJson(after))) {
      await appendAuditLog(tx, {
        actor: options.actor,
        action: previous ? "expense_wait.update" : "expense_wait.save",
        entity: "expense_wait",
        entityId: row.id,
        ...(before ? { before } : {}),
        after,
      });
    }
    return { id: row.id, status: "waiting" };
  });
}

/** Serialize saves with a monthly close. A later-arriving wait stays saved; posting rechecks the close. */
async function lockExpenseWaitPeriod(tx: Tx, date: CalendarDate): Promise<void> {
  const dateValue = toDbDate(date);
  const candidate = await tx.fiscalYear.findFirst({
    where: { startDate: { lte: dateValue }, endDate: { gte: dateValue } },
    select: { id: true },
  });
  if (!candidate) return;
  await tx.$queryRaw`SELECT "id" FROM "fiscal_year" WHERE "id" = ${candidate.id} FOR UPDATE`;
}

/** The queued expenses and the pending lines that match them. Waiting rows never affect the badge. */
export async function listExpenseWaits(
  db: Db,
  options: { limit?: number | null } = {},
): Promise<ExpenseWaitListRow[]> {
  const rows = await db.expenseWait.findMany({
    where: { status: "waiting" },
    orderBy: [{ spentOn: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    ...(options.limit === null ? {} : { take: options.limit ?? 100 }),
    select: waitSelect,
  });
  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      walletId: row.walletId,
      walletName: row.wallet.name,
      spentOn: fromDbDate(row.spentOn),
      amount: row.amount.toString(),
      partnerName: row.partnerName,
      description: row.description,
      documentId: row.documentId,
      documentName: row.document?.originalName ?? null,
      ...(row.document?.cardReceipts[0]
        ? { submitter: row.document.cardReceipts[0].submitter.name ?? "名前未登録" }
        : {}),
      candidates: await candidatesFor(db, row),
    })),
  );
}

/** Load the current candidates after a user saves a waiting expense. */
export async function loadExpenseWaitCandidates(
  db: Db,
  id: string,
): Promise<ExpenseWaitListRow | null> {
  const row = await db.expenseWait.findFirst({
    where: { id, status: "waiting" },
    select: waitSelect,
  });
  if (!row) return null;
  return {
    id: row.id,
    walletId: row.walletId,
    walletName: row.wallet.name,
    spentOn: fromDbDate(row.spentOn),
    amount: row.amount.toString(),
    partnerName: row.partnerName,
    description: row.description,
    documentId: row.documentId,
    documentName: row.document?.originalName ?? null,
    candidates: await candidatesFor(db, row),
  };
}

/** Load an editable waiting item while retaining its idempotency key. */
export async function getExpenseWaitDraft(db: Db, id: string): Promise<ExpenseWaitDraft | null> {
  const row = await db.expenseWait.findFirst({
    where: { id, status: "waiting" },
    select: waitSelect,
  });
  if (!row) return null;
  const form = expenseEntrySchema.parse(row.formData);
  const decision = expenseAssetDecisionSchema
    .optional()
    .parse((row.formData as Prisma.JsonObject).assetDecision);
  return {
    id: row.id,
    updatedAt: row.updatedAt.toISOString(),
    requestId: row.requestId,
    walletId: row.walletId,
    partnerName: row.partnerName,
    documentId: row.documentId,
    documentName: row.document?.originalName ?? null,
    form: {
      entryDate: form.entryDate,
      description: form.description,
      accountId: form.accountId,
      amount: form.amount.toString(),
      taxCategoryCode: form.taxCategoryCode,
      segmentId: form.segmentId ?? "",
      partnerId: form.partnerId ?? "",
      memoTagIds: [...form.memoTagIds],
      ...(decision ? { assetDecision: decision } : {}),
      ...(form.schedule ? { schedule: form.schedule } : {}),
      detailLines: form.detailLines.map((line) => ({
        ...(line.schedule ? { schedule: line.schedule } : {}),
        accountId: line.accountId,
        amount: line.amount.toString(),
        taxCategoryCode: line.taxCategoryCode,
        segmentId: line.segmentId ?? "",
        memoTagIds: [...line.memoTagIds],
      })),
    },
  };
}

/** Use the selected pending withdrawal to post and match the waiting expense in one transaction. */
export async function registerExpenseWaitFromStatement(
  db: Db,
  waitId: string,
  statementId: string,
  options: { actor: string },
): Promise<MatchedExpenseWait> {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${statementId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "expense_wait" WHERE "id" = ${waitId} FOR UPDATE`;
    const wait = await tx.expenseWait.findUnique({ where: { id: waitId }, select: waitSelect });
    if (!wait)
      throw new SettingsError("待機中の経費が見つかりません。画面を読み込み直してください");
    if (
      wait.status === "matched" &&
      wait.walletTransactionId === statementId &&
      wait.journalEntryId
    ) {
      const entry = await tx.journalEntry.findUnique({
        where: { id: wait.journalEntryId },
        select: { id: true, no: true },
      });
      if (entry) return { waitId, statementId, entry, alreadyMatched: true };
    }
    if (wait.status !== "waiting") throw new SettingsError("この経費はすでに処理済みです");
    const line = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id: statementId },
      select: {
        id: true,
        walletId: true,
        txnDate: true,
        amount: true,
        status: true,
        counterpartyRaw: true,
        wallet: { select: { isActive: true } },
      },
    });
    if (!line || line.status !== "pending") {
      throw new SettingsError("この明細は処理済みです。明細の状態を確認してください");
    }
    if (!line.wallet.isActive || !candidateMatches(wait, line)) {
      throw new SettingsError("口座・金額・日付・取引先が一致しません。候補を選び直してください");
    }
    const formData = wait.formData as Prisma.JsonObject;
    const form = expenseEntrySchema.parse(formData);
    const assetDecision = expenseAssetDecisionSchema.optional().parse(formData.assetDecision);
    const entryInput = {
      ...formData,
      type: "expense",
      entryDate:
        form.schedule ||
        form.detailLines.some((line) => line.schedule) ||
        (assetDecision && assetDecision.kind !== "keep")
          ? fromDbDate(wait.spentOn)
          : fromDbDate(line.txnDate),
      counterpart: `wallet:${wait.walletId}`,
      timing: "settled" as const,
      dueDate: "",
      documentId: wait.documentId ?? "",
    } as SimpleEntryFormInput;
    const posted = await requireBookExpenses().postExpenseWithAssetDecision(
      tx,
      entryInput,
      formData.assetDecision,
      options,
    );
    await settleWalletTransactionWithEntry(tx, line.id, posted.id, options);
    const updated = await tx.expenseWait.update({
      where: { id: wait.id },
      data: {
        status: "matched",
        walletTransactionId: line.id,
        journalEntryId: posted.id,
        matchedAt: new Date(),
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "expense_wait.match",
      entity: "expense_wait",
      entityId: wait.id,
      before: snapshot(wait),
      after: snapshot(updated),
    });
    return {
      waitId: wait.id,
      statementId: line.id,
      entry: { id: posted.id, no: posted.no },
      alreadyMatched: false,
    };
  });
}

const WAIT_NOT_FOUND = "待機中の経費が見つかりません。画面を読み込み直してください";
const RESOLVED_WAIT = "この経費はすでに処理済みです。要対応を開き直してください";

async function lockExpenseWait(tx: Tx, id: string): Promise<ExpenseWait> {
  await tx.$queryRaw`SELECT "id" FROM "expense_wait" WHERE "id" = ${id} FOR UPDATE`;
  const row = await tx.expenseWait.findUnique({ where: { id } });
  if (!row) throw new SettingsError(WAIT_NOT_FOUND);
  return row;
}

async function cancelLockedWait(
  tx: Tx,
  row: ExpenseWait,
  reason: string,
  actor: string,
  recordedEntry?: { id: string; no: number },
) {
  const updated = await tx.expenseWait.update({
    where: { id: row.id },
    data: { status: "cancelled", cancelledAt: new Date(), cancelReason: reason },
  });
  await appendAuditLog(tx, {
    actor,
    action: "expense_wait.cancel",
    entity: "expense_wait",
    entityId: row.id,
    before: snapshot(row),
    after: { ...snapshot(updated), ...(recordedEntry ? { recordedEntry } : {}) },
    reason,
  });
}

/** Cancel an item that is still waiting; its record remains in the audit history. */
export async function cancelExpenseWait(
  db: Db,
  id: string,
  reason: string,
  options: { actor: string },
): Promise<void> {
  const cleanReason = reason.trim();
  if (!cleanReason || cleanReason.length > 200)
    throw new SettingsError("取消の理由を 200 字以内で入力してください", { field: "reason" });
  await runInTransaction(db, async (tx) => {
    const row = await lockExpenseWait(tx, id);
    if (row.status === "cancelled") return;
    if (row.status !== "waiting")
      throw new SettingsError("照合済みの経費は、取引の画面で取消してください");
    await cancelLockedWait(tx, row, cleanReason, options.actor);
  });
}

type AlternatePayment = "cash" | "owner" | "unpaid" | "employee";
const METHOD_LABELS: Record<AlternatePayment, string> = {
  cash: "現金",
  owner: "役員立替",
  unpaid: "未払",
  employee: "社員立替",
};

type WaitReference = Pick<ExpenseWaitDraft, "id" | "updatedAt">;

async function resolveByPosting<T extends { id: string; no: number }>(
  db: Db,
  reference: WaitReference,
  method: AlternatePayment,
  date: CalendarDate,
  dateField: "entryDate" | "spentOn",
  documentId: string | null,
  options: { actor: string },
  post: (tx: Tx, row: ExpenseWait) => Promise<T>,
): Promise<T> {
  return runInTransaction(db, async (tx) => {
    const row = await lockExpenseWait(tx, reference.id);
    if (row.status !== "waiting") throw new SettingsError(RESOLVED_WAIT);
    if (row.updatedAt.toISOString() !== reference.updatedAt) {
      throw new SettingsError("待機中の経費が更新されました。画面を読み込み直してください");
    }
    if (date !== fromDbDate(row.spentOn)) {
      throw new SettingsError(
        "待機中の経費と同じ利用日で記録してください。入力内容を読み直してください",
        {
          field: dateField,
        },
      );
    }
    if (row.documentId && documentId !== row.documentId) {
      throw new SettingsError("待機中の経費で選んだ証憑を引き継いでください", {
        field: "documentId",
      });
    }
    if (documentId && !row.documentId) {
      // A draft picking up a new document competes with any other wait that selects the same file.
      await lockAvailableEvidence(tx, documentId);
      const used = await tx.expenseWait.findFirst({
        where: { documentId, id: { not: row.id }, status: { in: ["waiting", "matched"] } },
        select: { id: true },
      });
      if (used) {
        throw new SettingsError("この証憑は別の待機中経費に使われています", {
          field: "documentId",
        });
      }
    }
    const entry = await post(tx, row);
    await cancelLockedWait(
      tx,
      row,
      `支払方法を${METHOD_LABELS[method]}に変更して記録`,
      options.actor,
      {
        id: entry.id,
        no: entry.no,
      },
    );
    return entry;
  });
}

/** Record a waiting expense using a confirmed cash wallet, owner advance or outstanding payable. */
export async function recordExpenseWait(
  db: Db,
  reference: WaitReference,
  method: Exclude<AlternatePayment, "employee">,
  input: SimpleEntryFormInput,
  options: { actor: string; assetDecision?: unknown },
) {
  const data = expenseEntrySchema.parse(input);
  return resolveByPosting(
    db,
    reference,
    method,
    data.entryDate,
    "entryDate",
    data.documentId,
    options,
    async (tx) => {
      if (method === "unpaid") {
        if (data.timing !== "later") {
          throw new SettingsError("未払として記録するには、支払期日と取引先を選んでください", {
            field: "dueDate",
          });
        }
      } else {
        const wallet =
          data.counterpart?.kind === "wallet"
            ? await tx.wallet.findUnique({
                where: { id: data.counterpart.walletId },
                select: { kind: true, isActive: true },
              })
            : null;
        if (wallet?.kind !== method || !wallet.isActive) {
          throw new SettingsError("選んだ支払方法に合う有効な口座を使ってください", {
            field: "counterpart",
          });
        }
      }
      return requireBookExpenses().postExpenseWithAssetDecision(
        tx,
        input,
        options.assetDecision,
        options,
      );
    },
  );
}

/** Preserve the waiting expense's breakdown and tags in the existing employee claim accrual. */
export async function submitExpenseClaimForWait(
  db: Db,
  reference: WaitReference,
  input: ExpenseClaimSubmitInput,
  options: { actor: string },
) {
  const data = expenseClaimSubmitSchema.parse(input);
  return resolveByPosting(
    db,
    reference,
    "employee",
    data.spentOn,
    "spentOn",
    data.documentId,
    options,
    async (tx, row) => {
      const { detailLines, memoTagIds, schedule } = expenseEntrySchema.parse(row.formData);
      if (schedule || detailLines.some((line) => line.schedule))
        throw new SettingsError("立替精算の前に期間按分を外してください");
      const { entry } = await submitExpenseClaim(tx, input, options, { detailLines, memoTagIds });
      return entry;
    },
  );
}

/** The five-second undo after matching: reverse the entry and return the line and wait to pending. */
export async function undoExpenseWaitMatch(
  db: Db,
  id: string,
  options: { actor: string },
): Promise<{ reversalNo: number; reversalDate: CalendarDate }> {
  return runInTransaction(db, async (tx) => {
    const peek = await tx.expenseWait.findUnique({
      where: { id },
      select: { walletTransactionId: true },
    });
    if (peek?.walletTransactionId) {
      await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${peek.walletTransactionId} FOR UPDATE`;
    }
    await tx.$queryRaw`SELECT "id" FROM "expense_wait" WHERE "id" = ${id} FOR UPDATE`;
    const row = await tx.expenseWait.findUnique({ where: { id } });
    if (!row || row.status !== "matched" || !row.walletTransactionId || !row.journalEntryId) {
      throw new SettingsError("取消できる直前の記録がありません");
    }
    if (!row.matchedAt || Date.now() - row.matchedAt.getTime() > 5_000) {
      throw new SettingsError("登録直後の取消時間を過ぎました。取引の画面から訂正してください");
    }
    const before = snapshot(row);
    const decision = expenseAssetDecisionSchema
      .optional()
      .parse((row.formData as Prisma.JsonObject).assetDecision);
    if (decision && decision.kind !== "keep") {
      const assets = await tx.fixedAsset.findMany({
        where: { acquisitionEntryId: row.journalEntryId, voidedAt: null },
        select: { id: true },
      });
      for (const asset of assets)
        await requireBookExpenses().voidFixedAsset(
          tx,
          asset.id,
          { reason: "登録直後の取消" },
          options,
        );
    }
    await voidJournalEntryWithOpenDate(
      tx,
      row.journalEntryId,
      { reason: "登録直後の取消" },
      options,
    );
    await reopenWalletTransaction(
      tx,
      row.walletTransactionId,
      { reason: "登録直後の取消" },
      options,
    );
    const entry = await tx.journalEntry.findUnique({
      where: { id: row.journalEntryId },
      select: { reversal: { select: { no: true, entryDate: true } } },
    });
    if (!entry?.reversal)
      throw new SettingsError("反対仕訳が確認できません。取引の状態を読み直してください");
    const updated = await tx.expenseWait.update({
      where: { id },
      data: {
        status: "waiting",
        walletTransactionId: null,
        journalEntryId: null,
        matchedAt: null,
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "expense_wait.undo",
      entity: "expense_wait",
      entityId: id,
      before,
      after: snapshot(updated),
      reason: "登録直後の取消",
    });
    return {
      reversalNo: entry.reversal.no,
      reversalDate: fromDbDate(entry.reversal.entryDate),
    };
  });
}
