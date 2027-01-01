"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  closeMonthlyPeriod as closeMonthlyPeriodInDb,
  cancelYearEnd,
  closeYear,
  disposeFixedAsset,
  getPrismaClient,
  loadMonthlyReview,
  recordMonthlyWalletBalance,
  markFilingDeadline,
  SettingsError,
  postAccrual,
  postInventory,
  postMonthlyDepreciation,
  postMonthlyExpenses,
  postYearEndExpenses,
  voidYearEndExpenses,
  cancelExpenseSchedule,
  postMonthlyInventory,
  voidMonthlyAdjustment,
  voidZeroInventory,
  type InventoryEntryInput,
  postConsumptionTaxSettlement,
  postCorporateTax,
  postDeferredAmortization,
  postDepreciation,
  registerFixedAsset,
  importFixedAssets,
  previewFixedAssetImport,
  registerCarriedDeferredAsset,
  type CarriedDeferredAssetInput,
  reopenYear,
  setYearEndCheck,
  startYearEnd,
  updateFixedAsset,
  voidFixedAsset,
  voidYearEndEntry,
  type AccrualEntryInput,
  type ConsumptionTaxSettlementInput,
  type CorporateTaxEntryInput,
  type DeferredAmortizationInput,
  type FixedAssetDisposeInput,
  type FixedAssetRegisterInput,
  type FixedAssetUpdateInput,
  type FixedAssetVoidInput,
  type YearEndCheckInput,
  type YearEndTransitionInput,
  type YearEndTransitionResult,
  type YearEndVoidInput,
  previewMonthlyClose as previewMonthlyPeriod,
  summarizeOpenBookChecks,
  todayInJapan,
  type MonthlyClosePreview,
} from "@niho-finance/db";
import { formatYen, type CalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction, payrollVisibility } from "@/lib/authz";
import { formatYenDisplay } from "@/lib/format";

/*
 * Server Actions of /closing (16-year-end §1.1, §3–§9) and of the fixed asset ledger (§5). The
 * repository validates every input with its Zod schemas, locks the fiscal years and writes the audit
 * log as the IAP user (`lib/actor.ts`; `NIHO_FINANCE_ACTOR` locally). Expected failures come back as `{ ok: false }` with the field of each
 * problem. Amounts go back as text: bigint stays on the server.
 */

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });

/** Form values from the client: a plain object (the repository checks every field). */
const valuesSchema = z.record(z.string(), z.unknown());
const monthSchema = z.string().regex(/^\d{4}-\d{2}$/u, "対象月を確認してください");

function values<T>(input: unknown): T {
  return valuesSchema.parse(input) as T;
}

export type MonthlyCloseDialogPreview = MonthlyClosePreview & { pendingChecks: number };

/** 管理者・経理向けの月次締めプレビュー。未完了確認は表示し、明細待ちだけ締めを止める。 */
export async function previewMonthlyCloseAction(
  month: string,
): Promise<ActionResult<MonthlyCloseDialogPreview>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const selectedMonth = monthSchema.parse(month);
    const database = prisma();
    const preview = await previewMonthlyPeriod(database, selectedMonth);
    const today = todayInJapan();
    const [review, bookChecks] = await Promise.all([
      loadMonthlyReview(
        database,
        preview.range.from,
        preview.range.to,
        today,
        await payrollVisibility(),
      ),
      summarizeOpenBookChecks(database, preview.range.from, preview.range.to),
    ]);
    const pendingChecks =
      review.statements +
      review.statementGaps +
      review.evidence +
      review.waiting +
      review.originals +
      review.balances.length +
      review.deadlines +
      bookChecks.count +
      (review.adjustments?.pending ?? 0);
    return { ...preview, pendingChecks };
  });
}

/** 対象月末まで締める。DB 側でも明細待ち経費の有無を確認する。 */
export async function closeMonthlyPeriodAction(
  month: string,
): Promise<
  ActionResult<{ no: number; lockedThrough: CalendarDate | null; affectedCount: number }>
> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => closeMonthlyPeriodInDb(prisma(), monthSchema.parse(month), await by()),
    (result) => ({
      no: result.no,
      lockedThrough: result.lockedThrough,
      affectedCount: result.affectedCount,
    }),
  );
}

async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  // The checklist, the ledger, the journal, the reports and the shell all read what changed.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

// ---------------------------------------------------------------------------
// 期の遷移 (§1.1)
// ---------------------------------------------------------------------------

export interface YearEndTransitionData {
  no: number;
  lockedThrough: CalendarDate | null;
  /** 締める: the closing entry (`null` when the year had no P&L). */
  closingEntryNo: number | null;
}

function transitionData(result: YearEndTransitionResult): YearEndTransitionData {
  return {
    no: result.no,
    lockedThrough: result.lockedThrough,
    closingEntryNo: result.closingEntry?.no ?? null,
  };
}

/** 決算整理を始める (open → closing). The reason is optional. */
export async function startYearEndAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<YearEndTransitionData>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      startYearEnd(
        prisma(),
        parseId(fiscalYearId),
        values<YearEndTransitionInput>(input),
        await by(),
      ),
    transitionData,
  );
}

/** 決算整理をやめる (closing → open). The reason is required. */
export async function cancelYearEndAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<YearEndTransitionData>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      cancelYearEnd(
        prisma(),
        parseId(fiscalYearId),
        values<YearEndTransitionInput>(input),
        await by(),
      ),
    transitionData,
  );
}

/** 締める (closing → closed): posts the closing entry. */
export async function closeYearAction(
  fiscalYearId: string,
): Promise<ActionResult<YearEndTransitionData>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => closeYear(prisma(), parseId(fiscalYearId), {}, await by()),
    transitionData,
  );
}

/** 締めを戻す (closed → closing): voids the closing entry. The reason is required. */
export async function reopenYearAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<YearEndTransitionData>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      reopenYear(
        prisma(),
        parseId(fiscalYearId),
        values<YearEndTransitionInput>(input),
        await by(),
      ),
    transitionData,
  );
}

// ---------------------------------------------------------------------------
// 確認・計上・取消 (§3–§9)
// ---------------------------------------------------------------------------

/** 「照合した」「確認した」 / 「確認を外す」. */
export async function setYearEndCheckAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<null>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      setYearEndCheck(
        prisma(),
        parseId(fiscalYearId),
        values<YearEndCheckInput>(input),
        await by(),
      ),
    () => null,
  );
}

export interface PostedEntryNo {
  no: number;
}

/** 減価償却を計上: every asset with an amount for the year and no entry yet. */
export async function postDepreciationAction(
  fiscalYearId: string,
): Promise<ActionResult<{ count: number; total: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => postDepreciation(prisma(), parseId(fiscalYearId), {}, await by()),
    (posted) => ({
      count: posted.length,
      total: formatYenDisplay(posted.reduce((sum, item) => sum + item.amount, 0n)),
    }),
  );
}

/** 繰延資産の償却: 5 年 or 全額 of one account. */
export async function postDeferredAmortizationAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<PostedEntryNo>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      postDeferredAmortization(
        prisma(),
        parseId(fiscalYearId),
        values<DeferredAmortizationInput>(input),
        await by(),
      ),
    (entry) => ({ no: entry.no }),
  );
}

/** 前払・未払・前受・貯蔵品, with the reversal on the next year's first day when chosen. */
export async function postMonthlyDepreciationAction(
  month: string,
  confirmed: { assetId: string; amount: bigint }[],
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const rows = z.array(z.object({ assetId: z.string(), amount: z.bigint() })).parse(confirmed);
      return postMonthlyDepreciation(prisma(), monthSchema.parse(month), await by(), rows);
    },
    () => null,
  );
}

export async function postMonthlyInventoryAction(
  month: string,
  ending: unknown,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      postMonthlyInventory(
        prisma(),
        monthSchema.parse(month),
        { ending: z.string().parse(ending) },
        await by(),
      ),
    () => null,
  );
}

export async function voidMonthlyAdjustmentAction(
  month: string,
  kind: "depreciation" | "inventory" | "prepaid",
  reason: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => voidMonthlyAdjustment(prisma(), monthSchema.parse(month), kind, reason, await by()),
    () => null,
  );
}

export async function postInventoryAction(
  fiscalYearId: string,
  input: InventoryEntryInput,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      postInventory(
        prisma(),
        parseId(fiscalYearId),
        values<InventoryEntryInput>(input),
        await by(),
      ),
    () => null,
  );
}

export async function voidZeroInventoryAction(
  fiscalYearId: string,
  reason: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => voidZeroInventory(prisma(), parseId(fiscalYearId), { reason }, await by()),
    () => null,
  );
}

export async function postAccrualAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<{ no: number; reversalNo: number | null }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      postAccrual(prisma(), parseId(fiscalYearId), values<AccrualEntryInput>(input), await by()),
    (posted) => ({ no: posted.entry.no, reversalNo: posted.reversal?.no ?? null }),
  );
}

/** 消費税の精算. */
export async function postConsumptionTaxSettlementAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<PostedEntryNo>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      postConsumptionTaxSettlement(
        prisma(),
        parseId(fiscalYearId),
        values<ConsumptionTaxSettlementInput>(input),
        await by(),
      ),
    (entry) => ({ no: entry.no }),
  );
}

/** 法人税等の計上. */
export async function postCorporateTaxAction(
  fiscalYearId: string,
  input: unknown,
): Promise<ActionResult<PostedEntryNo>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      postCorporateTax(
        prisma(),
        parseId(fiscalYearId),
        values<CorporateTaxEntryInput>(input),
        await by(),
      ),
    (entry) => ({ no: entry.no }),
  );
}

export interface VoidedYearEndEntryData {
  no: number;
  reversalNo: number;
  /** The next year's accrual reversal voided with it. */
  accrualReversalNo: number | null;
}

/** 取り消す: an adjusting entry of a year not closed (with an accrual's reversal). */
export async function voidYearEndEntryAction(
  entryId: string,
  input: unknown,
): Promise<ActionResult<VoidedYearEndEntryData>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      voidYearEndEntry(prisma(), parseId(entryId), values<YearEndVoidInput>(input), await by()),
    (result) => ({
      no: result.voided.no,
      reversalNo: result.reversal.no,
      accrualReversalNo: result.accrualReversal?.voided.no ?? null,
    }),
  );
}

// ---------------------------------------------------------------------------
// 固定資産 (§5)
// ---------------------------------------------------------------------------

/** 固定資産の登録: from an acquisition entry, or with the 支出 posted in the same transaction. */
export async function previewFixedAssetImportAction(text: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(() => previewFixedAssetImport(prisma(), z.string().parse(text)));
}

export async function importFixedAssetsAction(text: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => importFixedAssets(prisma(), z.string().parse(text), await by()),
    (count) => count,
  );
}

export async function registerCarriedDeferredAssetAction(input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      registerCarriedDeferredAsset(prisma(), values<CarriedDeferredAssetInput>(input), await by()),
    () => null,
  );
}

export async function registerFixedAssetAction(
  input: unknown,
): Promise<ActionResult<{ id: string; name: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => registerFixedAsset(prisma(), values<FixedAssetRegisterInput>(input), await by()),
    (asset) => ({ id: asset.id, name: asset.name }),
  );
}

/** 編集. */
export async function updateFixedAssetAction(
  id: string,
  input: unknown,
): Promise<ActionResult<{ name: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      updateFixedAsset(prisma(), parseId(id), values<FixedAssetUpdateInput>(input), await by()),
    (asset) => ({ name: asset.name }),
  );
}

/** 登録を取り消す (a logical delete; the reason is required). */
export async function voidFixedAssetAction(
  id: string,
  input: unknown,
): Promise<ActionResult<{ name: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      voidFixedAsset(prisma(), parseId(id), values<FixedAssetVoidInput>(input), await by()),
    (asset) => ({ name: asset.name }),
  );
}

/** 除却・売却. */
export async function disposeFixedAssetAction(
  id: string,
  input: unknown,
): Promise<ActionResult<{ entryNo: number | null; bookValue: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      disposeFixedAsset(prisma(), parseId(id), values<FixedAssetDisposeInput>(input), await by()),
    (result) => ({ entryNo: result.entry?.no ?? null, bookValue: formatYen(result.bookValue) }),
  );
}

export async function recordMonthlyWalletBalanceAction(
  id: string,
  monthEnd: string,
  amount: string,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    await recordMonthlyWalletBalance(prisma(), parseId(id), monthEnd, amount, await actor());
    revalidatePath("/closing");
  });
}

export async function recordInterimFilingAction(id: string, completed: boolean) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const item = await prisma().calendarItem.findFirst({
      where: { id: parseId(id), ruleKey: "annual.interim-return", fiscalYearId: { not: null } },
      select: { id: true },
    });
    if (!item) throw new SettingsError("中間申告の期限が見つかりません");
    await markFilingDeadline(prisma(), item.id, completed === true, await by());
    revalidatePath("/", "layout");
  });
}

export async function postExpensesAction(
  month: string,
  confirmed: { scheduleId: string; amount: bigint; move: bigint }[],
  yearId?: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const options = await by();
      if (yearId) return postYearEndExpenses(prisma(), parseId(yearId), options, confirmed);
      return postMonthlyExpenses(
        prisma(),
        monthSchema.parse(month),
        options,
        z
          .array(z.object({ scheduleId: z.string(), amount: z.bigint(), move: z.bigint() }))
          .parse(confirmed),
      );
    },
    () => null,
  );
}

export async function cancelExpenseAction(
  month: string,
  input: { scheduleId: string; kind: "expense" | "refund"; partnerId?: string },
  yearId?: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      cancelExpenseSchedule(
        prisma(),
        monthSchema.parse(month),
        input,
        await by(),
        yearId ? parseId(yearId) : undefined,
      ),
    () => null,
  );
}

export async function voidYearEndExpensesAction(
  yearId: string,
  reason: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => voidYearEndExpenses(prisma(), parseId(yearId), reason, await by()),
    () => null,
  );
}
