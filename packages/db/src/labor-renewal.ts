import { createHash } from "node:crypto";
import { isCalendarDate, parseCalendarDate } from "@niho-finance/ledger";
import {
  calculateLaborYear,
  laborYearRates,
  laborWageMonth,
  type LaborWage,
  type LaborChoices,
  type LaborYear,
  parseYearMonth,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { stableJson } from "./stable-json";
import {
  getLaborInsuranceSettings,
  laborStart,
  renewalApplies,
  syncLaborRenewalDates,
  RENEWAL_PREFIX,
} from "./labor-insurance";
import { loadRuns } from "./payroll";
import { activeRuns } from "./payroll-filings";
import { getPayrollSettings } from "./payroll-settings-read";
import { toStoredBonusRun } from "./payroll-yearend";
import { loadPriorPay } from "./prior-pay";
import { lockSettings, runInTransaction } from "./transaction";
import type { LaborInsuranceYear } from "./prisma";
import { enabledFeatures } from "./company-features";

export const NOT_APPLICABLE = "労働保険が成立した年度の年度更新はありません";

const yearField = z.number().int().min(2000).max(9998);
const money = z.bigint().min(0n).max(999_999_999_999_999n);
const choicesSchema = z.object({
  declared: money,
  forecast: z.object({ labor: money, employment: money }).nullable(),
  refund: z.boolean(),
  installments: z.boolean(),
  adjustments: z.array(
    z.object({
      employeeId: z.string().min(1),
      labor: money,
      employment: money,
      reason: z.string().trim().min(1).max(300),
    }),
  ),
});
const date = z.string().refine(isCalendarDate).transform(parseCalendarDate);
const rate = z.object({ num: z.coerce.bigint().min(0n), den: z.coerce.bigint().positive() });
const rates = z.object({ workersRate: rate, employmentRate: rate, employmentEmployeeRate: rate });
const storedMoney = z
  .string()
  .regex(/^\d+$/)
  .transform((value) => BigInt(value));
const storedSnapshot = z.object({
  previousVersion: z.number().int().nullable(),
  since: z.string().transform(parseYearMonth).nullable(),
  choices: choicesSchema.extend({
    declared: storedMoney,
    forecast: z.object({ labor: storedMoney, employment: storedMoney }).nullable(),
    adjustments: z.array(
      z.object({
        employeeId: z.string(),
        labor: storedMoney,
        employment: storedMoney,
        reason: z.string(),
      }),
    ),
  }),
  previousRates: rates,
  rates,
  wages: z.array(
    z.object({
      employeeId: z.string(),
      name: z.string(),
      paymentDate: date,
      cutoff: date.nullable(),
      bonus: z.boolean(),
      prior: z.boolean(),
      fromMonth: z.string().transform(parseYearMonth).nullish(),
      officer: z.boolean(),
      insured: z.boolean(),
      amount: storedMoney,
      withheld: storedMoney,
    }),
  ),
});

export function readLaborYear(row: LaborInsuranceYear) {
  const { choices, since, wages, previousRates, rates, previousVersion } = storedSnapshot.parse(
    row.snapshot,
  );
  const input = { year: row.year, since, ...choices, wages, previousRates, rates };
  return { choices, input, previousVersion, result: calculateLaborYear(input) };
}

async function latest(db: Db, year: number) {
  return db.laborInsuranceYear.findFirst({ where: { year }, orderBy: { version: "desc" } });
}

/** A payment's journal entry names the version it was booked from. */
export const laborPaymentSource = (year: number, period: number, version: number) =>
  `${RENEWAL_PREFIX}${year}.${period}.${version}`;

/** The amounts the payment entries are made of: the same in two versions, the same entries. */
function booked(row: LaborInsuranceYear) {
  const { previousVersion, result } = readLaborYear(row);
  const { declared, final, contribution, credit, refund, withheld, payments } = result;
  return digest([
    previousVersion,
    declared,
    final.total,
    contribution,
    credit,
    refund,
    withheld,
    payments,
  ]);
}

/** The payments in the ledger, `outdated` when the latest version books other amounts. */
async function postedPayments(db: Db, year: number, saved: LaborInsuranceYear | null) {
  const rows = await db.journalEntry.findMany({
    where: {
      sourceKind: "payroll",
      sourceId: { startsWith: `${RENEWAL_PREFIX}${year}.` },
      status: "posted",
      reversalOfId: null,
    },
    select: { id: true, no: true, sourceId: true, entryDate: true },
  });
  const posted = rows.map(({ id, no, sourceId, entryDate }) => {
    const [period, version] = sourceId!.split(".").slice(-2).map(Number);
    return { id, no, period: period!, version: version!, date: fromDbDate(entryDate) };
  });
  const older = posted.filter((row) => row.version !== saved?.version);
  const versions = older.length
    ? await db.laborInsuranceYear.findMany({
        where: { year, version: { in: older.map((row) => row.version) } },
      })
    : [];
  return posted
    .map((row) => {
      const from = versions.find(({ version }) => version === row.version);
      const outdated =
        row.version !== saved?.version && !(saved && from && booked(from) === booked(saved));
      return { ...row, outdated };
    })
    .sort((a, b) => a.period - b.period);
}

/**
 * How last year's estimate stands in the ledger. "all": every payment is booked from its latest
 * version, so 前払費用 and 立替金 hold exactly that. "none": it was paid outside this screen.
 */
async function carriedEstimate(db: Db, previous: LaborInsuranceYear | null) {
  if (!previous) return { carried: "none" as const, priorEmployee: 0n };
  const posted = await postedPayments(db, previous.year, previous);
  if (!posted.length) return { carried: "none" as const, priorEmployee: 0n };
  const { payments, estimate } = readLaborYear(previous).result;
  return posted.length === payments.length && posted.every((row) => !row.outdated)
    ? { carried: "all" as const, priorEmployee: estimate.employee }
    : { carried: "partial" as const, priorEmployee: 0n };
}

async function wageTable(db: Db, year: number) {
  const [runs, bonuses, prior, periods, employees] = await Promise.all([
    loadRuns(db),
    db.payrollBonusRun.findMany({
      where: { payMonth: { gte: `${year - 1}-04` } },
      orderBy: { payMonth: "asc" },
    }),
    loadPriorPay(db),
    db.wagePeriod.findMany({ select: { employeeId: true, payMonth: true, endsOn: true } }),
    db.employee.findMany({
      where: { payrollReady: true },
      select: { id: true, name: true, kind: true, employmentInsured: true },
    }),
  ]);
  const closing = new Map(
    periods.map((row) => [`${row.employeeId}:${row.payMonth}`, fromDbDate(row.endsOn)]),
  );
  const people = new Map(employees.map((row) => [row.id, row]));
  const wages: LaborWage[] = [];
  for (const run of await activeRuns(db, runs)) {
    for (const { employeeId, name, kind, input, result } of run.items) {
      wages.push({
        employeeId,
        name,
        officer: kind === "officer",
        insured: input.coverage.employment,
        withheld: result.employmentInsurance?.employee ?? 0n,
        paymentDate: run.paymentDate,
        cutoff:
          closing.get(`${employeeId}:${run.payMonth}`) ?? fromDbDateOrNull(run.row.wageCutoffDate),
        amount: input.breakdown?.employmentWages ?? input.taxablePay + input.nonTaxablePay,
        bonus: false,
        prior: false,
      });
    }
  }
  const validBonuses = await db.journalEntry.findMany({
    where: { id: { in: bonuses.map((b) => b.payEntryId) }, status: "posted" },
    select: { id: true },
  });
  const allowed = new Set(validBonuses.map((b) => b.id));
  for (const stored of bonuses.filter((b) => allowed.has(b.payEntryId))) {
    const run = toStoredBonusRun(stored);
    for (const { employeeId, name, kind, input, result } of run.items) {
      wages.push({
        employeeId,
        name,
        officer: kind === "officer",
        insured: input.coverage.employment,
        withheld: result.employmentInsurance?.employee ?? 0n,
        paymentDate: run.paymentDate,
        cutoff: null,
        amount: input.bonus,
        bonus: true,
        prior: false,
      });
    }
  }
  for (const row of prior) {
    const employee = people.get(row.employeeId)!;
    wages.push({
      employeeId: row.employeeId,
      name: employee.name,
      officer: employee.kind === "officer",
      insured: employee.employmentInsured || row.employmentInsurance > 0n,
      withheld: row.employmentInsurance,
      paymentDate: row.paymentDate,
      cutoff: row.endsOn,
      fromMonth: row.fromMonth,
      amount: row.employmentWages,
      bonus: row.kind === "bonus",
      prior: true,
    });
  }
  return wages;
}

function digest(value: unknown) {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export async function loadLaborRenewal(db: Db, year: number) {
  yearField.parse(year);
  const company = await getLaborInsuranceSettings(db);
  if (!enabledFeatures(company).payroll || !company?.laborInsuranceNumber)
    throw new SettingsError("給与の機能と労働保険番号を確認してください");
  const [settings, startedOn, saved, previous, allWages] = await Promise.all([
    getPayrollSettings(db),
    laborStart(db),
    latest(db, year),
    latest(db, year - 1),
    wageTable(db, year),
  ]);
  const [posted, estimate] = await Promise.all([
    postedPayments(db, year, saved),
    carriedEstimate(db, previous),
  ]);
  const wages = allWages.filter((row) => {
    const month = laborWageMonth(row);
    return month >= `${year - 1}-04` && month <= `${year}-03`;
  });
  // What was withheld for the year now running stays in 預り金 for the next renewal, the months
  // before the app came into use included: the opening balance holds those.
  const reserved = allWages.filter((row) => laborWageMonth(row) > `${year}-03`);
  const old = saved ? readLaborYear(saved) : null;
  const business = settings.employmentInsuranceBusiness;
  const industry = company.workersCompensationIndustry;
  const problems: { message: string; href: string }[] = [];
  if (!industry && !business)
    problems.push({
      message: "労災保険の事業の種類・雇用保険の事業区分が未設定",
      href: "/settings/company",
    });
  if (
    industry &&
    !business &&
    (company.employmentOfficeNumber || wages.some((row) => row.insured && !row.officer))
  )
    problems.push({ message: "雇用保険の事業区分が未設定", href: "/payroll/settings" });
  const previousRates = laborYearRates(year - 1, industry, business);
  const rates = laborYearRates(year, industry, business);
  if (!previousRates || !rates)
    problems.push({
      message: `${[!previousRates ? year - 1 : null, !rates ? year : null].filter(Boolean).join("・")}年度の労働保険料率が未登録`,
      href: "/payroll/settings",
    });
  const previousChanged = Boolean(old && old.previousVersion !== (previous?.version ?? null));
  const choices = old
    ? {
        ...old.choices,
        declared: previousChanged && previous ? previous.estimated : old.choices.declared,
      }
    : {
        declared: previous?.estimated ?? 0n,
        forecast: null,
        refund: false,
        installments: false,
        adjustments: [],
      };
  const version = saved?.version ?? 0;
  const base = {
    year,
    version,
    problems,
    reserved: reserved.map(({ paymentDate, withheld }) => ({ paymentDate, withheld })),
    previous: previous?.estimated ?? null,
    ...estimate,
    declaredMissing: !saved && !previous,
    applies: renewalApplies(year, startedOn),
    startedOn,
    posted,
  };
  if (!rates || !previousRates || problems.length)
    return {
      ...base,
      input: null,
      result: null,
      changed: false,
      ratesChanged: false,
      delta: null,
      token: "",
    };
  const since = startedOn ? parseYearMonth(startedOn.slice(0, 7)) : null;
  const input = { year, since, wages, previousRates, rates, ...choices };
  const original = calculateLaborYear({ ...input, adjustments: [], forecast: null });
  const adjustments = choices.adjustments.filter((adj) =>
    original.persons.some(
      (p) =>
        p.employeeId === adj.employeeId &&
        p.officer &&
        adj.labor <= p.gross &&
        adj.employment <= p.insuredGross,
    ),
  );
  let result;
  let forecast = input.forecast;
  try {
    result = calculateLaborYear({ ...input, adjustments });
  } catch (error) {
    if (!(error instanceof RangeError) || !forecast) throw error;
    forecast = null;
    result = calculateLaborYear({ ...input, adjustments, forecast });
  }
  const current = {
    ...input,
    wages,
    adjustments,
    forecast,
  };
  const wagesChanged = Boolean(old && digest(old.result.persons) !== digest(result.persons));
  const changed = wagesChanged || previousChanged;
  const ratesChanged = Boolean(
    old && digest([old.input.rates, old.input.previousRates]) !== digest([rates, previousRates]),
  );
  const delta =
    old && wagesChanged
      ? {
          labor: result.laborWages - old.result.laborWages,
          employment: result.employmentWages - old.result.employmentWages,
        }
      : null;
  const token = digest({ version, current, previous: previous?.version });
  return { ...base, input: current, result, changed, ratesChanged, delta, token };
}

export async function saveLaborRenewal(
  db: Db,
  year: number,
  token: string,
  raw: LaborChoices,
  actor: string,
) {
  const choices = choicesSchema.parse(raw);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const state = await loadLaborRenewal(tx, year);
    if (!state.applies) throw new SettingsError(NOT_APPLICABLE);
    if (!state.input || token !== state.token)
      throw new SettingsError("賃金・料率・保存版が変わりました。再読み込みしてください");
    let result: LaborYear;
    try {
      result = calculateLaborYear({ ...state.input, ...choices });
    } catch (error) {
      if (error instanceof RangeError) throw new SettingsError(error.message);
      throw error;
    }
    if (state.posted.some((row) => row.period > result.payments.length))
      throw new SettingsError("延納の登録済みの期を確認してください");
    const version = state.version + 1;
    const { wages, rates, previousRates, since } = state.input;
    const previous = await latest(tx, year - 1);
    const snapshot = toAuditJson({
      since,
      wages,
      rates,
      previousRates,
      choices: {
        ...choices,
        forecast:
          result.labor === result.laborWages && result.employment === result.employmentWages
            ? null
            : choices.forecast,
        installments: result.split,
        refund: result.refund > 0n && choices.refund,
      },
      previousVersion: previous?.version ?? null,
      result,
    });
    const row = await tx.laborInsuranceYear.create({
      data: {
        id: newId(),
        year,
        version,
        snapshot,
        estimated: result.estimate.total,
        installments: result.split,
      },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "labor_insurance_year",
      entityId: row.id,
      action: "labor_insurance_year.save",
      after: { year, version },
    });
    await syncLaborRenewalDates(tx, actor, year);
    return version;
  });
}

export async function savedLaborYear(db: Db, year: number, version: number) {
  const company = await getLaborInsuranceSettings(db);
  if (!enabledFeatures(company).payroll || !company?.laborInsuranceNumber)
    throw new SettingsError("給与の機能と労働保険番号を確認してください");
  const row = await latest(db, year);
  if (!row || row.version !== version)
    throw new SettingsError("年度更新の保存版を確認してください");
  return readLaborYear(row).result;
}
