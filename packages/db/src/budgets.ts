import { createHash } from "node:crypto";
import { INSURANCE_SETTINGS_REQUIRED } from "@niho-finance/payroll";
import { freezeBudgetAmounts, type FrozenBudgetLine } from "@niho-finance/reports";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { loadCashPlan } from "./cash-plans";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { requireCompanyRow } from "./settings-read";
import { type WriteOptions } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

const frozenLines = z.array(
  z.object({
    month: z.string(),
    accountId: z.string(),
    segmentId: z.string().nullable(),
    amount: z
      .string()
      .regex(/^-?\d+$/)
      .transform(BigInt),
  }),
);

async function budgetContents(db: Db, yearNo: number) {
  const plan = await loadCashPlan(db, undefined, undefined, 12, { payrollDetail: true });
  if (plan.insuranceSettingsMissing)
    throw new SettingsError(`給与の設定で${INSURANCE_SETTINGS_REQUIRED}`);
  const fiscalYear = plan.source.fiscalYears.find((year) => year.no === yearNo);
  if (!fiscalYear) throw new SettingsError("会計期間を選び直してください");
  if (fiscalYear.status === "closed") throw new SettingsError("決算済みの期の予算は固められません");
  if (!plan.planId) throw new SettingsError("先に計画の行を追加してください");
  const rows = freezeBudgetAmounts(
    plan.source,
    {
      fiscalYear,
      from: fiscalYear.startDate,
      to: fiscalYear.endDate,
      preset: "year",
      segmentId: null,
    },
    plan.certainView.movements,
  );
  if (!rows.length) throw new SettingsError(`第 ${yearNo} 期に固める損益計画がありません`);
  const saleIds = new Set(
    plan.source.accounts
      .filter((account) => account.group === "sales")
      .map((account) => account.id),
  );
  const revenueIds = new Set(
    plan.source.accounts
      .filter((account) => account.kind === "revenue")
      .map((account) => account.id),
  );
  let sales = 0n;
  let revenue = 0n;
  let expense = 0n;
  for (const row of rows) {
    if (saleIds.has(row.accountId)) sales += row.amount;
    if (revenueIds.has(row.accountId)) revenue += row.amount;
    else expense += row.amount;
  }
  const snapshot = toAuditJson(rows);
  return {
    yearNo,
    fiscalYearId: fiscalYear.id,
    planId: plan.planId,
    rows: snapshot,
    signature: createHash("sha256").update(JSON.stringify({ fiscalYear, snapshot })).digest("hex"),
    sales: sales.toString(),
    expense: expense.toString(),
    profit: (revenue - expense).toString(),
  };
}

export async function previewBudget(db: Db, yearNo: number) {
  const { signature, sales, expense, profit } = await budgetContents(db, yearNo);
  return { signature, sales, expense, profit };
}

export async function freezeBudget(
  db: Db,
  yearNo: number,
  expected: string,
  options: WriteOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "cashPlan");
    const budget = await budgetContents(tx, yearNo);
    if (budget.signature !== expected)
      throw new SettingsError("計画が更新されました。予算にする内容を確認し直してください");
    const current = await tx.cashPlanVersion.findFirst({
      where: { planId: budget.planId, kind: "budget", key: budget.fiscalYearId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (
      current &&
      JSON.stringify(toAuditJson(frozenLines.parse(current.values))) === JSON.stringify(budget.rows)
    )
      return;
    const saved = await tx.cashPlanVersion.create({
      data: {
        id: newId(),
        planId: budget.planId,
        kind: "budget",
        key: budget.fiscalYearId,
        values: budget.rows,
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "cash_plan_version.budget",
      entity: "cash_plan_version",
      entityId: saved.id,
      before: current,
      after: saved,
    });
  });
}

export async function loadFrozenBudget(db: Db, fiscalYearId: string): Promise<FrozenBudgetLine[]> {
  const company = await requireCompanyRow(db);
  const saved = await db.cashPlanVersion.findFirst({
    where: { plan: { companyId: company.id }, kind: "budget", key: fiscalYearId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return saved ? frozenLines.parse(saved.values) : [];
}
