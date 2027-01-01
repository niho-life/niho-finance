import { isCalendarDate, parseYenInput } from "@niho-finance/ledger";
import {
  buildCorporateFiling,
  buildFinancialStatements,
  FILING_ADJUSTMENTS,
  FILING_TAXES,
  TAX_PAYMENT_ROWS,
  type CorporateFilingInputs,
  type FinancialStatementsSource,
  type FilingShareholder,
} from "@niho-finance/reports";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { lockFiscalYears } from "./closing";
import { SettingsError } from "./errors";
import {
  loadFinancialStatementsSource,
  loadFixedAssetRegister,
} from "./financial-statements-query";
import { loadFixedAssetLedger } from "./fixed-assets";
import { requireCompanyRow } from "./settings-read";
import { type WriteOptions } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

const amount = z
  .string()
  .max(25)
  .transform((text, ctx) => {
    const n = parseYenInput(text, { allowNegative: true });
    if (n !== null) return String(n);
    ctx.addIssue({ code: "custom", message: "金額は円の整数で入力してください" });
    return z.NEVER;
  });
const nonnegative = amount.refine((n) => BigInt(n) >= 0n, "0以上の金額を入力してください");
const positive = amount.refine((n) => BigInt(n) > 0n, "1以上の整数を入力してください");
const date = z.custom<`${number}-${number}-${number}`>(
  isCalendarDate,
  "日付は YYYY-MM-DD で入力してください",
);
const losses = z
  .array(
    z
      .object({
        startDate: date,
        endDate: date,
        remaining: nonnegative,
      })
      .refine((item) => item.startDate <= item.endDate, "開始日と終了日を確認してください"),
  )
  .max(20)
  .refine(
    (rows) => new Set(rows.map((row) => row.startDate)).size === rows.length,
    "同じ事業年度を重複して記録できません",
  );
const taxAmounts = z.partialRecord(z.enum(FILING_TAXES.map((row) => row.key)), nonnegative);
const paymentSchema = z
  .array(
    z.object({
      code: z.enum(TAX_PAYMENT_ROWS.map((row) => row.code)),
      opening: nonnegative,
      assessed: amount,
      reserve: nonnegative,
      advance: nonnegative,
      expensed: nonnegative,
    }),
  )
  .max(TAX_PAYMENT_ROWS.length)
  .refine(
    (rows) => new Set(rows.map((row) => row.code)).size === rows.length,
    "同じ欄の明細を重複して記録できません",
  );
const inputsSchema = z.object({
  adjustments: z
    .partialRecord(z.enum(FILING_ADJUSTMENTS.map((row) => row.key)), nonnegative)
    .optional(),
  confirmedAdjustments: z.boolean().optional(),
  openingReserve: amount.optional(),
  priorLosses: losses.optional(),
  carriedLosses: losses.optional(),
  interestTax: nonnegative.optional(),
  meals: z
    .array(
      z.object({
        entryNo: z.int().positive(),
        people: z.int().positive().max(100_000),
        internal: z.boolean(),
      }),
    )
    .max(1000)
    .refine(
      (rows) => new Set(rows.map((row) => row.entryNo)).size === rows.length,
      "同じ仕訳番号を重複して記録できません",
    )
    .optional(),
  confirmedMeals: z.boolean().optional(),
  taxPayments: paymentSchema.optional(),
  interimAssessed: taxAmounts.optional(),
  finalTaxes: taxAmounts.optional(),
});
const shareholderSchema = z
  .array(
    z
      .object({
        name: z.string().trim().min(1).max(200),
        group: z.string().trim().min(1).max(100),
        shares: positive,
        since: date,
        until: date.optional(),
      })
      .refine((row) => !row.until || row.since < row.until, "保有開始日と終了日を確認してください"),
  )
  .max(200);

export function readCorporateFilingInputs(value: unknown): CorporateFilingInputs {
  return inputsSchema.parse(value ?? {});
}

export async function loadFilingShareholders(db: Db): Promise<FilingShareholder[]> {
  return shareholderSchema.parse(
    (await db.company.findFirst({ select: { filingShareholders: true } }))?.filingShareholders ??
      [],
  );
}

export async function saveFilingShareholders(db: Db, input: unknown, options: WriteOptions) {
  const data = shareholderSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    const before = shareholderSchema.parse(company.filingShareholders ?? []);
    if (JSON.stringify(before) === JSON.stringify(data)) return;
    await tx.company.update({ where: { id: company.id }, data: { filingShareholders: data } });
    await appendAuditLog(tx, {
      action: "filing.shareholders.update",
      entity: "company",
      entityId: company.id,
      actor: options.actor,
      before,
      after: data,
    });
  });
}

export async function saveCorporateFilingInputs(
  db: Db,
  fiscalYearId: string,
  input: unknown,
  options: WriteOptions & { preserveInterimAssessed?: boolean },
) {
  const data = inputsSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockFiscalYears(tx, [fiscalYearId]);
    const fiscalYear = await tx.fiscalYear.findUnique({ where: { id: fiscalYearId } });
    if (!fiscalYear) throw new SettingsError("会計期間が見つかりません");
    const before = readCorporateFilingInputs(fiscalYear.filingInputs);
    if (options.preserveInterimAssessed) data.interimAssessed = before.interimAssessed;
    if (JSON.stringify(before) === JSON.stringify(data)) return;
    await tx.fiscalYear.update({ where: { id: fiscalYearId }, data: { filingInputs: data } });
    await appendAuditLog(tx, {
      action: "filing.corporate.update",
      entity: "fiscal_year",
      entityId: fiscalYearId,
      actor: options.actor,
      before,
      after: data,
    });
  });
}

export async function loadCorporateFiling(
  db: Db,
  fiscalYearId: string,
  provided?: FinancialStatementsSource,
) {
  const year = await db.fiscalYear.findUnique({ where: { id: fiscalYearId } });
  if (!year) throw new SettingsError("会計期間が見つかりません");
  const source = provided ?? (await loadFinancialStatementsSource(db));
  const register = await loadFixedAssetRegister(db, fiscalYearId);
  const statements = buildFinancialStatements(source, fiscalYearId, {
    fixedAssets: register,
  });
  const ledger = await loadFixedAssetLedger(db, fiscalYearId);
  const prior = await db.fiscalYear.findFirst({
    where: { companyId: year.companyId, no: year.no - 1 },
    select: { filingInputs: true },
  });
  const inputs = readCorporateFilingInputs(year.filingInputs);
  const previous = prior ? readCorporateFilingInputs(prior.filingInputs) : null;
  const shareholders = await loadFilingShareholders(db);
  return {
    statements,
    inputs,
    previous,
    filing: buildCorporateFiling(source, statements, ledger.rows, inputs, previous, shareholders),
  };
}
