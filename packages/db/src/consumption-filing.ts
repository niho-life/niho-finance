import { parseYenInput } from "@niho-finance/ledger";
import {
  buildConsumptionFiling,
  SIMPLIFIED_TAX_CLASSES,
  type ConsumptionFilingInputs,
  type FinancialStatementsSource,
} from "@niho-finance/reports";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { lockFiscalYears } from "./closing";
import { loadConsumptionTaxAssessments } from "./consumption-tax-assessment";
import { SettingsError } from "./errors";
import { loadFinancialStatementsSource } from "./financial-statements-query";
import { getCompany, listFiscalYears, type WriteOptions } from "./settings";
import { runInTransaction } from "./transaction";

const currency = z
  .string()
  .max(25)
  .transform((text, ctx) => {
    const amount = parseYenInput(text);
    if (amount !== null) return String(amount);
    ctx.addIssue({ code: "custom", message: "金額は0以上の円の整数で入力してください" });
    return z.NEVER;
  });
const taxClass = z.union(SIMPLIFIED_TAX_CLASSES.map((value) => z.literal(value)));
const defaults = z
  .array(
    z.object({
      match: z.string().trim().min(1).max(200),
      taxClass,
    }),
  )
  .max(200)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.match.normalize("NFKC").toLowerCase())).size === rows.length,
    "同じ名称を重複して指定できません",
  );
const consumptionFilingSchema = z.object({
  interimNational: currency.optional(),
  interimLocal: currency.optional(),
  finalNational: currency.optional(),
  classDefault: taxClass.optional(),
  byPartner: defaults.optional(),
  byItem: defaults.optional(),
  overrides: z
    .array(z.object({ entryNo: z.int().positive(), lineNo: z.int().positive(), taxClass }))
    .max(1500)
    .refine(
      (rows) => new Set(rows.map((row) => `${row.entryNo}/${row.lineNo}`)).size === rows.length,
      "同じ仕訳の行を重複して指定できません",
    )
    .optional(),
  proportional: z.boolean().optional(),
  ordinaryTransactions: z.boolean().optional(),
  voluntaryInterim: z.boolean().optional(),
});

export function readConsumptionFilingInputs(value: unknown): ConsumptionFilingInputs {
  return consumptionFilingSchema.parse(value ?? {});
}

export async function loadConsumptionFilingInputs(db: Db, id: string) {
  const year = await db.fiscalYear.findUnique({
    where: { id },
    select: { consumptionFiling: true },
  });
  return readConsumptionFilingInputs(year?.consumptionFiling);
}

export async function saveConsumptionFilingInputs(
  db: Db,
  fiscalYearId: string,
  input: unknown,
  options: WriteOptions,
) {
  const data = consumptionFilingSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    await lockFiscalYears(tx, [fiscalYearId]);
    const year = await tx.fiscalYear.findUnique({ where: { id: fiscalYearId } });
    if (!year || year.consumptionTax === "exempt")
      throw new SettingsError("課税事業者の会計期間を選んでください");
    const before = readConsumptionFilingInputs(year.consumptionFiling);
    if (JSON.stringify(before) === JSON.stringify(data)) return;
    await tx.fiscalYear.update({ where: { id: fiscalYearId }, data: { consumptionFiling: data } });
    await appendAuditLog(tx, {
      action: "filing.consumption.update",
      entity: "fiscal_year",
      entityId: fiscalYearId,
      actor: options.actor,
      before,
      after: data,
    });
  });
}

export async function loadConsumptionFiling(
  db: Db,
  id: string,
  provided?: FinancialStatementsSource,
) {
  const year = await db.fiscalYear.findUnique({ where: { id } });
  if (!year || year.consumptionTax === "exempt") return null;
  const source = provided ?? (await loadFinancialStatementsSource(db));
  const previous = await db.fiscalYear.findFirst({
    where: { companyId: year.companyId, no: year.no - 1 },
    select: { consumptionFiling: true },
  });
  const prior = previous ? readConsumptionFilingInputs(previous.consumptionFiling) : null;
  const inputs = readConsumptionFilingInputs(year.consumptionFiling);
  const assessments = await loadConsumptionTaxAssessments(
    db,
    await listFiscalYears(db),
    await getCompany(db),
  );
  const assessment = assessments.years[id];
  const basis =
    assessment?.taxable === null
      ? null
      : assessment && !assessment.basis
        ? 0n
        : (assessment?.basis?.annualized ?? null);
  return { filing: buildConsumptionFiling(source, id, inputs, prior, basis), inputs };
}
