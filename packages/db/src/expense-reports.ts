import type { ExpenseReportActor } from "./actor-types";
export type { ExpenseReportActor } from "./actor-types";
import {
  expenseLineDetails,
  allowsSmallPurchaseException,
  bookOnlyPurchaseProblem,
  distanceAmount,
  expenseTaxCategoryCode,
  expenseTaxRate,
  expenseTaxRateProblem,
  bookOnlyPurchase,
  isCalendarDate,
  resolveTaxRule,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { features } from "./features";
import { getCompanyFeatures, newEntrySegmentOverride } from "./company-features";
import { assertExpenseReceiptSplitAmount, lockAvailableEvidence } from "./entries";
import { updateDocument } from "./documents";
import { SettingsError } from "./errors";
import { lockExternalDocumentNumbers } from "./external-document-numbers";
import {
  APPROVAL_SKIPPED_LABEL,
  requireExpenseUser,
  resolveRequestApproval,
} from "./expense-approver";
import {
  distanceSchema,
  transportAmount,
  transportSchema,
  type ExpenseTransport,
} from "./expense-transport";
import { listFiscalYears } from "./settings-read";
import { loadConsumptionTaxAssessments } from "./consumption-tax-assessment";
import { todayInJapan, toDbDate } from "./dates";
import { loadTaxRules } from "./tax-rules";
import { optionalInvoiceRegistrationNumber } from "./schemas/fields";
import { listExpenseItems, expenseItemMapping, expenseItemTaxOn } from "./expense-items";
import { expenseReportHistory } from "./expense-report-history";
import { assertExpenseClaimantMaySubmit, submitExpenseClaim, voidExpenseClaim } from "./expenses";
import { newId } from "./ids";
import { PREAPPROVAL_SUMMARY, requirePreapprovalHandoff } from "./preapproval-links";
import { queueNotification } from "./notifications";
import { Prisma, type ExpenseReportStatus } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

export { expenseReportHistory, expenseLineDetails };

export const EXPENSE_REPORT_LABELS: Record<ExpenseReportStatus, string> = {
  draft: "下書き",
  pending: "承認待ち",
  returned: "差戻し",
  payable: "支払待ち",
  paid: "支払済み",
  rejected: "却下",
  void: "取消済み",
};

const id = z.string().min(1).max(64);
export const lineSchema = z
  .object({
    dealId: id.optional(),
    itemId: id,
    spentOn: z.string().refine(isCalendarDate, "利用日を選んでください"),
    amount: z.string().regex(/^[1-9][0-9]{0,8}$/, "金額は正の整数で入力してください"),
    description: z.string().trim().min(1, "内容を書いてください").max(60),
    externalNumber: z.string().trim().max(100).optional(),
    externalIssuer: z.string().trim().max(200).optional(),
    duplicateReason: z.string().trim().max(300).optional(),
    documentId: id.nullish(),
    itemName: z.string().max(40).optional(),
    transport: transportSchema.optional(),
    distance: distanceSchema.optional(),
    taxRate: z.enum(["10", "8", "1", "none"]).optional(),
    /** Picked by hand: another 利用日 keeps it, also after the draft is opened again (02 §3). */
    taxRateChosen: z.boolean().optional(),
    registration: z.enum(["registered", "none", "unknown"]).optional(),
    registrationNumber: optionalInvoiceRegistrationNumber.optional(),
    taxOverride: id.optional(),
    claimId: id.optional(),
  })
  .refine((line) => !(line.transport && line.distance), "精算方法を選んでください")
  .refine(
    (line) => !line.registrationNumber || line.registration === "registered",
    "登録番号の有無を確認してください",
  )
  .superRefine((line, context) => {
    const message = expenseTaxRateProblem(line.taxRate, line.spentOn);
    if (message) context.addIssue({ code: "custom", message });
  })
  .transform((line) =>
    line.transport
      ? {
          ...line,
          amount: transportAmount(line.transport).toString(),
          description: line.transport.purpose,
        }
      : line,
  )
  .refine((line) => BigInt(line.amount) <= 999_999_999n, "明細の金額が上限を超えています");
const draftSchema = z.object({
  id: id.optional(),
  claimantId: id.optional(),
  preapprovalId: id.optional(),
  title: z.string().trim().min(1, "題を入力してください").max(80),
  comment: z.string().trim().max(500).optional(),
  lines: z.array(lineSchema).max(30),
});

export type ExpenseReportLine = z.infer<typeof lineSchema>;

function editable(state: ExpenseReportStatus): boolean {
  return state === "draft" || state === "returned";
}

function accounting(actor: ExpenseReportActor) {
  return actor.role === "owner" || actor.role === "accountant";
}

function allowedView(actor: ExpenseReportActor): Prisma.ExpenseReportWhereInput {
  return accounting(actor)
    ? {}
    : {
        OR: [
          { claimantId: actor.id },
          {
            approverId: actor.id,
            status: { in: ["pending", "returned", "payable", "paid", "rejected", "void"] },
          },
        ],
      };
}

export async function listExpenseReports(
  db: Db,
  actor: ExpenseReportActor,
  options: { claimantOnly?: boolean } = {},
) {
  const [own, approvals] = await Promise.all([
    db.expenseReport.findMany({
      where: {
        ...(!options.claimantOnly && accounting(actor)
          ? { OR: [{ claimantId: actor.id }, { createdBy: actor.email }] }
          : { claimantId: actor.id }),
        NOT: { history: { array_contains: [{ action: "下書きを削除" }] } },
      },
      orderBy: { updatedAt: "desc" },
      take: options.claimantOnly ? undefined : 100,
    }),
    options.claimantOnly
      ? []
      : db.expenseReport.findMany({
          where: { approverId: actor.id, status: "pending" },
          orderBy: { updatedAt: "desc" },
          include: { claimant: { select: { name: true } } },
          take: 100,
        }),
  ]);
  return { own, approvals };
}

export async function getExpenseReport(db: Db, id: string, actor: ExpenseReportActor) {
  return db.expenseReport.findFirst({
    where: { id, ...allowedView(actor) },
    include: {
      claimant: { select: { name: true } },
      approver: { select: { name: true } },
      preapproval: { select: PREAPPROVAL_SUMMARY },
      claims: {
        select: {
          id: true,
          amount: true,
          status: true,
          account: { select: { name: true } },
          taxCategory: { select: { name: true } },
          journalEntry: { select: { no: true } },
          paymentId: true,
        },
      },
    },
  });
}

export async function expenseDealOptions(db: Db) {
  return (await features.find((f) => f.claimDeals)?.claimDeals?.list(db)) ?? null;
}
export async function expenseDealNames(db: Db, lines: ExpenseReportLine[]) {
  const ids = lines.flatMap((line) => (line.dealId ? [line.dealId] : []));
  return (await features.find((f) => f.claimDeals)?.claimDeals?.names(db, ids)) ?? [];
}
export function expenseReportLines(lines: Prisma.JsonValue): ExpenseReportLine[] {
  return z.array(lineSchema).parse(lines);
}

/** After leaving, only 経理 can settle what the employee paid while employed. */
async function requireClaimant(
  tx: Prisma.TransactionClient,
  claimantId: string,
  actor: ExpenseReportActor,
) {
  const claimant = await tx.user.findFirst({
    where: { id: claimantId, isActive: true },
    select: { employee: { select: { kind: true, leftOn: true } } },
  });
  if (
    !claimant ||
    (!accounting(actor) &&
      claimant.employee?.leftOn &&
      claimant.employee.leftOn < toDbDate(todayInJapan()))
  ) {
    throw new SettingsError("立替えた人を選んでください");
  }
  assertExpenseClaimantMaySubmit(claimant.employee?.kind);
}

async function prepareLines(
  tx: Prisma.TransactionClient,
  lines: ExpenseReportLine[],
  pending?: ExpenseReportLine[],
  allowOverride = false,
) {
  const result: ExpenseReportLine[] = [];
  const items = await listExpenseItems(tx);
  for (const line of lines) {
    const mapped = expenseItemMapping(items, line.itemId, allowOverride && !!line.taxOverride);
    const original = pending?.find(
      (row) =>
        row.itemId === line.itemId &&
        !!row.distance === !!line.distance &&
        row.distance?.unitPriceTenths === line.distance?.unitPriceTenths,
    );
    // A requested line keeps the calculation and the price it was requested with.
    const price = original ? original.distance?.unitPriceTenths : mapped.unitPriceTenths;
    if (!!price !== !!line.distance)
      throw new SettingsError("経費の種類と計算のしかたを確認してください");
    const next = { ...line, itemName: mapped.name };
    delete next.claimId;
    if (!allowOverride) delete next.taxOverride;
    if (line.distance && price) {
      next.distance = { ...line.distance, unitPriceTenths: price };
      next.amount = distanceAmount(next.distance).toString();
    }
    // 交通費 and 距離精算 have no rate to choose: always the one of the kind.
    const fixedRate = Boolean(line.transport || line.distance);
    if (line.registration || line.distance || (line.taxRate && fixedRate)) {
      next.taxRate =
        (fixedRate ? undefined : line.taxRate) ??
        expenseTaxRate(expenseItemTaxOn(mapped, line.spentOn));
    }
    result.push(lineSchema.parse(next));
  }
  return result;
}

export async function expensePostingTaxes(db: Db, lines: ExpenseReportLine[]) {
  const [rules, categories, years, items] = await Promise.all([
    loadTaxRules(db),
    db.taxCategory.findMany({
      where: { isActive: true, direction: { not: "sales" } },
      orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      select: { code: true, name: true },
    }),
    listFiscalYears(db),
    listExpenseItems(db),
  ]);
  const needsSmall =
    items.some(
      (item) =>
        item.bookOnlyReason === "small" ||
        bookOnlyPurchase(item.taxCategoryCode)?.reason.key === "small",
    ) ||
    lines.some(
      (line) => line.taxOverride && bookOnlyPurchase(line.taxOverride)?.reason.key === "small",
    );
  const assessments = needsSmall ? await loadConsumptionTaxAssessments(db, years, null) : null;
  // The limits of the exceptions are per purchase: the parts of one receipt count together.
  const purchase = (line: ExpenseReportLine) =>
    line.documentId && !line.transport ? `${line.documentId} ${line.spentOn}` : null;
  const totals = new Map<string, bigint>();
  for (const line of lines) {
    const key = purchase(line);
    if (key) totals.set(key, (totals.get(key) ?? 0n) + BigInt(line.amount));
  }
  return lines.map((line) => {
    const item = items.find((row) => row.id === line.itemId);
    if (!item?.isActive || !item.canPost)
      return { selected: undefined, options: [], mapping: undefined };
    const year = years.find((y) => y.startDate <= line.spentOn && line.spentOn <= y.endDate);
    const taxable = !!year && year.consumptionTax !== "exempt";
    const assessment = year && assessments?.years[year.id];
    const base = expenseItemTaxOn(
      { taxCategoryCode: item.taxCategoryCode, accountCode: item.account.code },
      line.spentOn,
    );
    const exception = item.bookOnlyReason ?? bookOnlyPurchase(base)?.reason.key;
    const gross = totals.get(purchase(line) ?? "") ?? BigInt(line.amount);
    const publicTransport = line.transport && gross < 30_000n && expenseTaxRate(base) !== "none";
    const reason = publicTransport ? "public_transport" : exception;
    const special = reason && taxable && (line.taxRate || line.registration);
    const codeFor = (bookOnlyReason: string | null) =>
      expenseTaxCategoryCode(base, { ...line, bookOnlyReason }, rules);
    const options = categories.filter(({ code }) => {
      const book = bookOnlyPurchase(code);
      if (book?.reason.key === "small" && !needsSmall) return false;
      if (line.distance && book?.reason.key === "public_transport") return false;
      if (
        bookOnlyPurchaseProblem(code, {
          date: line.spentOn,
          gross,
          taxable,
          smallEligible: !!assessment && allowsSmallPurchaseException(assessment),
          missingBefore: !!assessment?.missingBefore,
        })
      )
        return false;
      try {
        return !!resolveTaxRule(code, line.spentOn, rules);
      } catch {
        return false;
      }
    });
    const option = (code: string | null) => options.find((row) => row.code === code);
    // Over the limit of the exception, 登録番号 decides as for any other purchase.
    const undecided = !!bookOnlyPurchase(base) && (line.registration ?? "unknown") === "unknown";
    const selected = line.taxOverride
      ? option(line.taxOverride)
      : ((special ? option(codeFor(reason)) : undefined) ??
        (special && undecided ? undefined : option(codeFor(null))));
    return { selected, options, mapping: expenseItemMapping(items, line.itemId, true) };
  });
}

async function checkReceiptAmounts(
  tx: Prisma.TransactionClient,
  lines: ExpenseReportLine[],
  actor?: ExpenseReportActor,
) {
  const amountsById = new Map<string, bigint[]>();
  for (const { documentId, amount } of lines) {
    if (!documentId) continue;
    const amounts = amountsById.get(documentId) ?? [];
    amounts.push(BigInt(amount));
    amountsById.set(documentId, amounts);
  }
  // Lock every receipt before posting any line, in the same order across reports.
  const receipts = [...amountsById].sort(([left], [right]) => left.localeCompare(right));
  for (const [documentId, amounts] of receipts) {
    await lockAvailableEvidence(tx, documentId, true, undefined, true);
    const receipt = await tx.document.findUniqueOrThrow({
      where: { id: documentId },
      select: { amount: true },
    });
    const total = amounts.reduce((sum, amount) => sum + amount, 0n);
    if (receipt.amount === total) continue;
    if (
      actor &&
      (receipt.amount === null ? amounts.length > 1 : await followsLines(tx, documentId))
    ) {
      await updateDocument(
        tx,
        { id: documentId, amount: total.toString() },
        { actor: actor.email, reason: AMOUNT_FROM_LINES },
      );
    } else if (amounts.length > 1) {
      assertExpenseReceiptSplitAmount(receipt.amount, total);
    }
  }
}

const AMOUNT_FROM_LINES = "立替の明細から記録";

/**
 * A split receipt without an amount takes the total of its lines, which the approver checks. That
 * amount follows later corrections of the lines until the receipt itself is changed.
 */
async function followsLines(tx: Prisma.TransactionClient, documentId: string) {
  const last = await tx.auditLog.findFirst({
    where: { entity: "document", entityId: documentId, action: "document.update" },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    select: { reason: true },
  });
  return last?.reason === AMOUNT_FROM_LINES;
}

async function checkReceipts(
  tx: Prisma.TransactionClient,
  lines: ExpenseReportLine[],
  actor: ExpenseReportActor,
  existing: ExpenseReportLine[],
  reportId: string | null,
) {
  const ids = [...new Set(lines.flatMap(({ documentId }) => (documentId ? [documentId] : [])))];
  if (!ids.length) return;
  const allowed = await tx.document.count({
    where: {
      id: { in: ids },
      status: { not: "voided" },
      ...(accounting(actor)
        ? {}
        : {
            OR: [
              { uploadedBy: actor.email },
              {
                id: { in: existing.flatMap((line) => (line.documentId ? [line.documentId] : [])) },
              },
            ],
          }),
    },
  });
  if (allowed !== ids.length) throw new SettingsError("申請に使える証憑を選んでください");
  await checkReceiptAmounts(tx, lines, actor);
  await checkReportUse(tx, ids, reportId);
}

export async function checkReportUse(
  tx: Prisma.TransactionClient,
  ids: string[],
  reportId: string | null,
) {
  const uses = await tx.$queryRaw<{ found: number }[]>`
    SELECT 1 AS found FROM expense_report r
    WHERE r.id IS DISTINCT FROM ${reportId}::text
      AND r.status IN ('pending', 'returned', 'payable', 'paid')
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(r.lines) AS line
        WHERE line->>'documentId' IN (${Prisma.join(ids)})
      )
    LIMIT 1`;
  if (uses.length) {
    throw new SettingsError("この証憑は別の立替精算の申請で使われています", {
      field: "documentId",
    });
  }
}

const REQUESTS_OFF = "経費の申請を利用できません";

async function requestsEnabled(db: Db) {
  return (await getCompanyFeatures(db)).expenseRequests;
}

/** While 経費の申請 is off, receipts are added only to reports already under way (10 §4.9). */
export async function requireExpenseUpload(db: Db, actor: ExpenseReportActor) {
  await requireExpenseUser(db, actor);
  if (await requestsEnabled(db)) return;
  const underway = await db.expenseReport.count({
    where: accounting(actor)
      ? { status: { in: ["pending", "returned"] } }
      : { status: "returned", claimantId: actor.id },
  });
  if (!underway) throw new SettingsError(REQUESTS_OFF);
}

export function saveExpenseReport(db: Db, input: unknown, actor: ExpenseReportActor) {
  const draft = draftSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "expenseReports");
    const before = draft.id
      ? await tx.expenseReport.findFirst({ where: { id: draft.id, ...allowedView(actor) } })
      : null;
    if (draft.id && !before) throw new SettingsError("申請が見つかりません");
    if ((!before || before.status === "draft") && !(await requestsEnabled(tx)))
      throw new SettingsError(REQUESTS_OFF);
    const isRequester =
      !before || before.claimantId === actor.id || before.createdBy === actor.email;
    const correction = Boolean(before && before.status === "pending" && accounting(actor));
    if (before && !(editable(before.status) && isRequester) && !correction) {
      throw new SettingsError("この状態の申請は編集できません");
    }
    const claimantId =
      before?.claimantId ?? (accounting(actor) ? draft.claimantId : undefined) ?? actor.id;
    await requireClaimant(tx, claimantId, actor);
    if (!before && draft.preapprovalId) {
      await requirePreapprovalHandoff(tx, draft.preapprovalId, actor, claimantId, "reimbursement");
    }
    const previous = before ? expenseReportLines(before.lines) : [];
    const lines = await prepareLines(
      tx,
      draft.lines,
      correction ? previous : undefined,
      accounting(actor),
    );
    if (lines.some((line) => line.taxOverride)) {
      const taxes = await expensePostingTaxes(tx, lines);
      if (taxes.some((tax, index) => lines[index]?.taxOverride && !tax.selected)) {
        throw new SettingsError("有効な税区分を選んでください");
      }
    }
    await checkReceipts(tx, lines, actor, previous, before?.id ?? null);
    const data = {
      claimantId,
      title: draft.title,
      comment: draft.comment || null,
      lines: toAuditJson(lines),
    };
    const history = before ? expenseReportHistory(before.history) : [];
    const overrides = correction
      ? await tx.taxCategory.findMany({
          where: {
            code: { in: [...previous, ...lines].flatMap((line) => line.taxOverride ?? []) },
          },
          select: { code: true, name: true },
        })
      : [];
    const describe = (line: ExpenseReportLine) =>
      [
        line.spentOn,
        line.itemName ?? "",
        `${line.amount}円`,
        expenseLineDetails(line),
        overrides.find((row) => row.code === line.taxOverride)?.name,
      ]
        .filter(Boolean)
        .join(" ");
    const record = before
      ? await tx.expenseReport.update({
          where: { id: before.id },
          data: {
            ...data,
            history: toAuditJson([
              ...history,
              ...(correction
                ? [
                    {
                      action: "訂正",
                      at: new Date().toISOString(),
                      by: actor.email,
                      reason: [previous, lines]
                        .map((rows) => rows.map(describe).join(" / "))
                        .join(" → "),
                    },
                  ]
                : []),
            ]),
          },
        })
      : await tx.expenseReport.create({
          data: {
            ...data,
            id: newId(),
            createdBy: actor.email,
            history: [],
            ...(draft.preapprovalId ? { preapprovalId: draft.preapprovalId } : {}),
          },
        });
    const receiptIds = [
      ...new Set(lines.flatMap(({ documentId }) => (documentId ? [documentId] : []))),
    ];
    if (before)
      await tx.expenseDraftEvidence.deleteMany({
        where: { reportId: record.id, documentId: { notIn: receiptIds } },
      });
    if (receiptIds.length)
      await tx.expenseDraftEvidence.createMany({
        data: receiptIds.map((documentId) => ({ reportId: record.id, documentId })),
        skipDuplicates: true,
      });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "expense_report",
      entityId: record.id,
      action: before ? "expense_report.update" : "expense_report.create",
      ...(before ? { before } : {}),
      after: record,
    });
    return record.id;
  });
}

const ACTIONS = z.enum(["submit", "withdraw", "approve", "return", "reject", "void"]);
type ReportAction = z.infer<typeof ACTIONS>;
const ACTION_LABEL: Record<ReportAction, string> = {
  submit: "申請",
  withdraw: "申請を取り消し",
  approve: "承認",
  return: "差戻し",
  reject: "却下",
  void: "取消",
};

export function nextExpenseReportStatus(
  status: ExpenseReportStatus,
  action: ReportAction,
  roles: { requester: boolean; approver: boolean; accounting: boolean },
): ExpenseReportStatus | null {
  switch (action) {
    case "submit":
      return roles.requester && editable(status) ? "pending" : null;
    case "withdraw":
      return roles.requester && status === "pending" ? "draft" : null;
    case "approve":
      return roles.approver && status === "pending" ? "payable" : null;
    case "return":
      return roles.approver && status === "pending" ? "returned" : null;
    case "reject":
      return roles.approver && status === "pending" ? "rejected" : null;
    case "void":
      return (roles.requester && (editable(status) || status === "pending")) ||
        (roles.accounting && status === "payable")
        ? "void"
        : null;
  }
}

export async function transitionExpenseReport(
  db: Db,
  reportId: string,
  command: unknown,
  comment: unknown,
  actor: ExpenseReportActor,
  revision?: number,
): Promise<{ revision: number; status: ExpenseReportStatus }> {
  const action = ACTIONS.parse(command);
  const reason = z.string().trim().max(500).parse(comment);
  if ((action === "return" || action === "reject") && !reason) {
    throw new SettingsError("理由を書いてください", { field: "reason" });
  }
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "expenseReports");
    const report = await tx.expenseReport.findFirst({
      where: { id: reportId, ...allowedView(actor) },
    });
    if (!report) throw new SettingsError("申請が見つかりません");
    if (action === "void" && report.status !== "draft" && !reason)
      throw new SettingsError("理由を書いてください", { field: "reason" });
    const requester =
      report.claimantId === actor.id || (accounting(actor) && report.createdBy === actor.email);
    const approver = report.approverId === actor.id && actor.id !== report.claimantId;
    const status = nextExpenseReportStatus(report.status, action, {
      requester,
      approver,
      accounting: accounting(actor),
    });
    if (!status || (action === "withdraw" && revision !== report.revision)) {
      throw new SettingsError("この状態の申請は操作できません");
    }
    const history = [
      ...expenseReportHistory(report.history),
      {
        action:
          action === "void" && report.status === "draft" ? "下書きを削除" : ACTION_LABEL[action],
        at: new Date().toISOString(),
        by: actor.email,
        ...(reason ? { reason } : {}),
      },
    ];
    const data: Prisma.ExpenseReportUncheckedUpdateInput = {
      status,
      history: toAuditJson(history),
    };
    const stored = expenseReportLines(report.lines);
    const lines =
      action === "submit" ? await prepareLines(tx, stored, undefined, accounting(actor)) : stored;
    if (action === "submit") {
      if (lines.some((l) => l.dealId)) {
        const options = await expenseDealOptions(tx);
        lines.forEach((line, index) => {
          if (!options) delete line.dealId;
          else if (line.dealId && !options.some((d) => d.id === line.dealId))
            throw new SettingsError("案件を選び直してください", {
              field: "lines." + index + ".dealId",
            });
        });
      }
      data.lines = toAuditJson(lines);
    }
    if (
      (action === "submit" || action === "approve") &&
      lines.some(
        (line) => line.transport && transportAmount(line.transport) >= 30_000n && !line.documentId,
      )
    ) {
      throw new SettingsError("3 万円以上の交通費には証憑を追加してください");
    }
    let notice:
      "approval_requested" | "expense_returned" | "expense_rejected" | "expense_cancelled" | null =
      null;
    let recipientId = report.claimantId;
    let approvalSkipped = false;
    let postingSegmentId = report.segmentId;
    if (action === "submit") {
      if (report.status === "draft" && !(await requestsEnabled(tx)))
        throw new SettingsError(REQUESTS_OFF);
      await requireClaimant(tx, report.claimantId, actor);
      if (!lines.length) throw new SettingsError("明細を 1 件以上追加してください");
      await checkReceipts(tx, lines, actor, lines, report.id);
      const claimant = await tx.user.findFirstOrThrow({
        where: { id: report.claimantId, isActive: true },
      });
      const commonSegment = await newEntrySegmentOverride(tx);
      const segment = commonSegment
        ? null
        : await tx.segment.findFirst({
            where: {
              isActive: true,
              ...(claimant.defaultSegmentId
                ? { id: claimant.defaultSegmentId }
                : { code: "corporate" }),
            },
          });
      postingSegmentId = commonSegment ?? segment?.id ?? null;
      if (!postingSegmentId)
        throw new SettingsError("管理者に所属の設定を確認してもらってください");
      await lockSettings(tx, "users");
      const { approverId } = await resolveRequestApproval(tx, report.claimantId);
      approvalSkipped = approverId === null;
      Object.assign(data, {
        revision: report.revision + 1,
        approverId,
        approvalSkipped,
        segmentId: postingSegmentId,
      });
      if (approverId) {
        notice = "approval_requested";
        recipientId = approverId;
      } else {
        data.status = "payable";
        history.push({
          action: APPROVAL_SKIPPED_LABEL,
          at: new Date().toISOString(),
          by: actor.email,
        });
        data.history = toAuditJson(history);
      }
    } else if (action === "withdraw") {
      data.approverId = null;
      data.segmentId = null;
    } else if (action === "return" || action === "reject") {
      notice = action === "return" ? "expense_returned" : "expense_rejected";
    } else if (action === "void") {
      if (report.status === "payable") {
        const claims = await tx.expenseClaim.findMany({
          where: { reportId, status: "submitted" },
          orderBy: { id: "asc" },
        });
        for (const claim of claims)
          await voidExpenseClaim(tx, claim.id, { reason }, { actor: actor.email }, true);
        if (accounting(actor) && report.claimantId !== actor.id) notice = "expense_cancelled";
      }
    }
    if (action === "approve" || approvalSkipped) {
      const periods = await expenseClosedPeriods(tx);
      const closed = lines.find((line) => isExpenseDateClosed(line.spentOn, periods));
      if (closed) {
        const month = closed.spentOn.slice(0, 7);
        throw new SettingsError(
          accounting(actor)
            ? `${month} は締めています。設定 › 会計期間 で締めを戻してから承認してください`
            : `${month} は締めています。差し戻すか、経理に締めを戻すよう頼んでください`,
        );
      }
      const claimDeals = features.find((f) => f.claimDeals)?.claimDeals;
      const dealIds = lines.flatMap((line) => line.dealId ?? []);
      const dealUserId = dealIds.length
        ? await claimDeals?.lock(tx, dealIds, actor.email)
        : undefined;
      await checkReceiptAmounts(tx, lines);
      await lockExternalDocumentNumbers(
        tx,
        lines.map((line) => ({
          ...line,
          amount: BigInt(line.amount),
          payable: false,
        })),
      );
      const taxes = await expensePostingTaxes(tx, lines);
      const postings = lines.map((line, index) => ({
        line,
        tax: taxes[index]?.selected,
        mapping: taxes[index]?.mapping,
      }));
      for (const { line, tax, mapping } of postings.sort((a, b) =>
        a.line.spentOn.localeCompare(b.line.spentOn),
      )) {
        if (!mapping) throw new SettingsError("有効な経費の種類を選んでください");
        if (!tax) throw new SettingsError("経理で税区分を選んでください");
        const posted = await submitExpenseClaim(
          tx,
          {
            ...line,
            ...mapping,
            taxCategoryCode: tax.code,
            claimantId: report.claimantId,
            segmentId: postingSegmentId,
          },
          { actor: actor.email },
          undefined,
          { id: report.id, ...(line.transport ? { transport: line.transport } : {}) },
        );
        if (line.dealId && dealUserId)
          await claimDeals?.attach(tx, {
            dealId: line.dealId,
            entryId: posted.entry.id,
            actor: actor.email,
            userId: dealUserId,
          });
        if (line.taxRate || line.registration || line.distance) line.claimId = posted.claim.id;
      }
      data.lines = toAuditJson(lines);
    }
    const updated = await tx.expenseReport.update({ where: { id: reportId }, data });
    if (["payable", "rejected", "void"].includes(updated.status)) {
      await tx.expenseDraftEvidence.deleteMany({ where: { reportId } });
    }
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "expense_report",
      entityId: reportId,
      action: `expense_report.${action}`,
      before: { status: report.status, lines: report.lines },
      after: {
        status: updated.status,
        lines: updated.lines,
        approverId: updated.approverId,
        approvalSkipped: updated.approvalSkipped,
      },
      reason: approvalSkipped ? APPROVAL_SKIPPED_LABEL : reason || null,
    });
    if (report.status === "pending" && status !== "pending") {
      await tx.notification.updateMany({
        where: {
          kind: "approval_requested",
          resourceId: reportId,
          eventKey: `${reportId}:${report.revision}`,
          status: "pending",
        },
        data: { status: "skipped" },
      });
    }
    if (notice)
      await queueNotification(tx, {
        kind: notice,
        recipientId,
        resourceId: reportId,
        eventKey: `${reportId}:${updated.revision}`,
        ...(reason ? { detail: reason.split("\n")[0] } : {}),
      });
    return { revision: updated.revision, status: updated.status };
  });
}

/** The caller supplies only the current session's user ID. */
export async function recentExpenseTransport(
  db: Db,
  claimantId: string,
): Promise<ExpenseTransport[]> {
  const rows = await db.expenseReport.findMany({
    where: { claimantId, status: { notIn: ["void", "rejected"] } },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: 40,
    select: { lines: true },
  });
  const seen = new Set<string>();
  const routes: ExpenseTransport[] = [];
  for (const row of rows) {
    for (const line of expenseReportLines(row.lines)) {
      if (!line.transport) continue;
      const key = JSON.stringify([line.transport.departure, line.transport.arrival]);
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(line.transport);
      if (routes.length === 5) return routes;
    }
  }
  return routes;
}

/** Periods that cannot accept expense postings. Dates on a report remain the actual dates. */
export async function expenseClosedPeriods(db: Db) {
  const years = await db.fiscalYear.findMany({
    where: { OR: [{ status: "closed" }, { lockedThrough: { not: null } }] },
    select: { startDate: true, endDate: true, lockedThrough: true, status: true },
  });
  return years.map((year) => ({
    from: year.startDate.toISOString().slice(0, 10),
    through: (year.status === "closed" ? year.endDate : year.lockedThrough!)
      .toISOString()
      .slice(0, 10),
  }));
}

export function isExpenseDateClosed(
  date: string,
  periods: readonly { from: string; through: string }[],
) {
  return periods.some((period) => date >= period.from && date <= period.through);
}

export async function listOpenExpenseReports(db: Db, range?: { from: string; to: string }) {
  const rows = await db.expenseReport.findMany({
    where: { status: { in: ["pending", "returned"] } },
    select: {
      id: true,
      title: true,
      status: true,
      lines: true,
      updatedAt: true,
      approverId: true,
      claimant: { select: { name: true } },
      approver: { select: { name: true } },
    },
    orderBy: { updatedAt: "asc" },
  });
  return rows.flatMap((row) => {
    const lines = expenseReportLines(row.lines).filter(
      (line) => !range || (line.spentOn >= range.from && line.spentOn <= range.to),
    );
    if (!lines.length) return [];
    return [
      {
        id: row.id,
        title: row.title,
        status: row.status,
        updatedAt: row.updatedAt,
        approverId: row.approverId,
        claimant: row.claimant.name,
        approver: row.approver?.name ?? null,
        amount: lines.reduce((sum, line) => sum + BigInt(line.amount), 0n),
      },
    ];
  });
}

export async function queueOverdueExpenseApprovals(db: Db, now: Date) {
  const cutoff = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  const rows = await db.expenseReport.findMany({
    where: { status: "pending", approverId: { not: null }, updatedAt: { lte: cutoff } },
    select: { id: true, approverId: true, revision: true },
  });
  for (const row of rows) {
    if (!row.approverId) continue;
    await queueNotification(db, {
      recipientId: row.approverId,
      kind: "approval_requested",
      resourceId: row.id,
      eventKey: `expense_reminder:${row.id}:${row.revision}:${Math.floor(now.getTime() / (3 * 86400000))}`,
    });
  }
}
