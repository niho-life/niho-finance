import { parseCsvTable } from "@niho-finance/ledger";
import { addDays, daysBetween, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import type { YearMonth } from "@niho-finance/payroll";
import {
  buildCashflowForecast,
  buildCashPlan,
  buildFiscalLanding,
  monthsBetween,
  type CashflowForecast,
  remainingAssumptionMovements,
  recurringOccurrences,
  buildMonthlyCashflow,
  cashPlanAssumptionMovements,
  CASH_PLAN_KINDS,
  CASH_PLAN_KIND_LABELS,
  cashPlanEnd,
  type PlanningRole,
  type CashPlanAssumption,
  type CashPlanClosedMonth,
  type CashPlanMovement,
  type ReportSource,
} from "@niho-finance/reports";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import type { PayrollVisibility } from "./payroll-privacy";
import { getPayrollSettings } from "./payroll-settings-read";
import { requireInsuranceSettings } from "./payroll-settings";
import { cashPlanPayroll, estimateCashPlanHiringCost } from "./cash-plan-payroll";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { loadFrozenBudget } from "./frozen-budget";
import { cashPlanDepreciation } from "./cash-plan-depreciation";
import { loadSalesOutlook } from "./sales-outlook";
import { loadCashflowInputs } from "./recurring";
import { loadReportSource } from "./reports-query";
import { requireCompanyRow } from "./settings-read";
import { type WriteOptions } from "./settings";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const month = z
  .string()
  .refine((value) => isCalendarDate(`${value}-01`), "月を YYYY-MM の形で入力してください");
const compact = z
  .string()
  .trim()
  .max(100)
  .refine((value) => !/[\t\r\n]/.test(value));
const money = z
  .string()
  .regex(/^-?\d{1,12}$/, "円の整数を入力してください")
  .transform(BigInt);

const lineSchema = z
  .object({
    kind: z.enum(CASH_PLAN_KINDS),
    name: compact.refine((value) => value.length > 0, "名前を入力してください"),
    direction: z.enum(["in", "out"]),
    amount: money.refine((value) => value > 0n, "金額は1円以上にしてください"),
    startMonth: month,
    endMonth: month.nullable(),
    growthYen: money,
    growthBps: z.number().int().min(-10_000).max(10_000),
    timing: z.number().int().min(0).max(3).nullable(),
    accountId: compact.nullable(),
    segmentId: compact.nullable(),
    partnerId: compact.nullable(),
    counterparty: compact.nullable(),
    insured: z.boolean(),
  })
  .refine((line) => !line.endMonth || line.startMonth <= line.endMonth, {
    path: ["endMonth"],
    message: "終了月は開始月以降にしてください",
  })
  .refine((line) => line.growthYen === 0n || line.growthBps === 0, {
    path: ["growthYen"],
    message: "増え方は定額か率のどちらかを選んでください",
  });
export type CashPlanLineInput = z.input<typeof lineSchema>;

function readLines(
  lines: readonly (Omit<CashPlanAssumption, "kind" | "direction"> & {
    kind: string;
    direction: string;
    updatedAt: Date;
  })[],
): (CashPlanAssumption & { updatedAt: Date })[] {
  return lines.map((line) => ({
    ...line,
    kind: z.enum(CASH_PLAN_KINDS).parse(line.kind),
    direction: z.enum(["in", "out"]).parse(line.direction),
  }));
}

async function planRecord(db: Db) {
  const company = await requireCompanyRow(db);
  const plan = await db.cashPlan.findUnique({
    where: { companyId: company.id },
    include: {
      lines: { where: { deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      versions: { where: { kind: "month_start" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  return { plan, monthly: company.monthlyAdjustmentsEnabled };
}

async function normalizedLine(
  db: Db,
  input: CashPlanLineInput,
  start: CalendarDate,
  actor?: string,
): Promise<Omit<CashPlanAssumption, "id">> {
  const line = lineSchema.parse(input);
  if (line.startMonth < start.slice(0, 7) || line.startMonth > cashPlanEnd(start).slice(0, 7)) {
    throw new SettingsError("開始月を計画の12か月から選んでください", { field: "startMonth" });
  }
  const partner = line.partnerId
    ? await db.partner.findUnique({ where: { id: line.partnerId } })
    : null;
  if (line.partnerId && !partner) throw new SettingsError("取引先を選び直してください");
  const direction = line.kind === "sale" ? "in" : line.kind === "once" ? line.direction : "out";
  const role: PlanningRole =
    direction === "in"
      ? "sales"
      : line.kind === "hire"
        ? "salary"
        : line.kind === "contract"
          ? "contract"
          : "other_expense";
  const account = line.accountId
    ? await db.account.findUnique({ where: { id: line.accountId } })
    : await db.account.findFirst({
        where: { planningRole: role, isActive: true },
        orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
      });
  if (
    line.accountId &&
    (!account || (direction === "in" ? account.kind !== "revenue" : account.kind !== "expense"))
  ) {
    throw new SettingsError("入金には収益の科目、支出には費用の科目を選んでください", {
      field: "accountId",
    });
  }
  const segment = line.segmentId
    ? await db.segment.findUnique({ where: { id: line.segmentId } })
    : null;
  if (line.segmentId && !segment) throw new SettingsError("セグメントを選び直してください");
  const user =
    !segment && line.kind === "hire" && actor
      ? await db.user.findFirst({
          where: { email: actor, isActive: true, defaultSegment: { isActive: true } },
          select: { defaultSegmentId: true },
        })
      : null;
  return {
    ...line,
    direction,
    counterparty: partner ? null : line.counterparty,
    accountId: account?.id ?? null,
    segmentId: segment?.id ?? user?.defaultSegmentId ?? null,
    timing: line.timing ?? partner?.paymentDueMonths ?? 0,
    endMonth: line.kind === "once" ? line.startMonth : line.endMonth,
    insured: line.kind === "hire" && line.insured,
  };
}

async function withCashPlanWrite<T>(
  db: Db,
  work: (tx: Tx, plan: { id: string; startedOn: Date; revision: number }) => Promise<T>,
): Promise<T> {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "cashPlan");
    const company = await requireCompanyRow(tx);
    let plan = await tx.cashPlan.upsert({
      where: { companyId: company.id },
      update: {},
      create: { id: newId(), companyId: company.id, startedOn: toDbDate(todayInJapan()) },
    });
    const today = todayInJapan();
    if (today > cashPlanEnd(fromDbDate(plan.startedOn))) {
      const previous = plan;
      plan = await tx.cashPlan.update({
        where: { id: plan.id },
        data: { startedOn: toDbDate(today) },
      });
      await appendAuditLog(tx, {
        actor: "system",
        action: "cash_plan.roll",
        entity: "cash_plan",
        entityId: plan.id,
        before: previous,
        after: plan,
      });
    }
    const result = await work(tx, plan);
    await tx.cashPlan.update({ where: { id: plan.id }, data: { revision: { increment: 1 } } });
    return result;
  });
}

/** 予定の採用 is one person's pay: whoever cannot see the line cannot write it either (23 §3). */
function requireHireAccess(kinds: readonly (string | undefined)[], options: PayrollVisibility) {
  if (kinds.includes("hire") && !options.payrollDetail)
    throw new SettingsError("予定の採用は、給与を扱う権限がある人が登録してください");
}

export async function saveCashPlanLine(
  db: Db,
  id: string | null,
  input: CashPlanLineInput,
  options: WriteOptions & PayrollVisibility,
) {
  return withCashPlanWrite(db, async (tx, plan) => {
    const values = await normalizedLine(tx, input, fromDbDate(plan.startedOn), options.actor);
    const before = id
      ? await tx.cashPlanLine.findFirst({ where: { id, planId: plan.id, deletedAt: null } })
      : null;
    if (id && !before) throw new SettingsError("行が見つかりません。画面を読み込み直してください");
    requireHireAccess([values.kind, before?.kind], options);
    const after = before
      ? await tx.cashPlanLine.update({ where: { id: before.id }, data: values })
      : await tx.cashPlanLine.create({ data: { ...values, id: newId(), planId: plan.id } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: before ? "cash_plan_line.update" : "cash_plan_line.create",
      entity: "cash_plan_line",
      entityId: after.id,
      before,
      after,
    });
    return after.id;
  });
}

export async function setCashPlanLineDeleted(
  db: Db,
  id: string,
  deleted: boolean,
  options: WriteOptions & PayrollVisibility,
) {
  return withCashPlanWrite(db, async (tx, plan) => {
    const before = await tx.cashPlanLine.findFirst({ where: { id, planId: plan.id } });
    if (!before) throw new SettingsError("行が見つかりません。画面を読み込み直してください");
    requireHireAccess([before.kind], options);
    if ((before.deletedAt !== null) === deleted) return;
    const after = await tx.cashPlanLine.update({
      where: { id },
      data: { deletedAt: deleted ? new Date() : null },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: deleted ? "cash_plan_line.delete" : "cash_plan_line.restore",
      entity: "cash_plan_line",
      entityId: id,
      before,
      after,
    });
  });
}

export function settleCashPlanLine(
  db: Db,
  id: string,
  settledThrough: string | null,
  expectedUpdatedAt: Date | string,
  options: WriteOptions & PayrollVisibility,
) {
  const value = month.nullable().parse(settledThrough);
  return withCashPlanWrite(db, async (tx, plan) => {
    const before = await tx.cashPlanLine.findFirst({
      where: { id, planId: plan.id, deletedAt: null },
    });
    if (!before || before.direction !== "in" || before.partnerId)
      throw new SettingsError("取引先のない売上の行を選んでください");
    if (before.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime())
      throw new SettingsError("行が更新されました。画面を読み込み直してください");
    if (before.settledThrough === value) return;
    const after = await tx.cashPlanLine.update({
      where: { id },
      data: {
        settledThrough: value,
        updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "cash_plan_line.update",
      entity: "cash_plan_line",
      entityId: id,
      before,
      after,
    });
  });
}

export async function loadCashPlan(
  db: Db,
  today = todayInJapan(),
  existingSource?: ReportSource,
  monthCount = 12,
  options: { payrollDetail?: boolean; prospects?: boolean; customerDetail?: boolean } = {},
) {
  if ("$transaction" in db)
    return db.$transaction((tx) => readCashPlan(tx, today, existingSource, monthCount, options), {
      isolationLevel: "RepeatableRead",
      timeout: 30000,
    });
  return readCashPlan(db, today, existingSource, monthCount, options);
}

async function readCashPlan(
  db: Db,
  today: CalendarDate,
  existingSource: ReportSource | undefined,
  monthCount: number,
  options: { payrollDetail?: boolean; prospects?: boolean; customerDetail?: boolean },
) {
  const [settings, source, { plan, monthly }] = await Promise.all([
    getPayrollSettings(db),
    existingSource ?? loadReportSource(db, { ...options, includeAssetPresence: true }),
    planRecord(db),
  ]);
  const savedStart = plan ? fromDbDate(plan.startedOn) : today;
  const start = today > cashPlanEnd(savedStart) ? today : savedStart;
  const end = cashPlanEnd(start, monthCount);
  const fiscalYear = source.fiscalYears.find(
    (year) => year.startDate <= today && today <= year.endDate,
  );
  const previous =
    fiscalYear && source.fiscalYears.filter((year) => year.endDate < fiscalYear.startDate).at(-1);
  const count = fiscalYear
    ? Math.max(monthCount, monthsBetween(start, fiscalYear.endDate).length)
    : monthCount;
  const through = cashPlanEnd(start, count);
  const insurance =
    settings.kenpoPrefecture && settings.employmentInsuranceBusiness
      ? requireInsuranceSettings(settings)
      : null;
  const [inputs, payroll, depreciation, budget] = await Promise.all([
    loadCashflowInputs(db, { start: today, days: Math.max(0, daysBetween(today, through)) }),
    insurance ? cashPlanPayroll(db, source, start, today, settings, count) : [],
    cashPlanDepreciation(db, source, start, through, today, monthly),
    fiscalYear && plan ? loadFrozenBudget(db, fiscalYear.id, plan.id) : [],
  ]);
  const outlook = await loadSalesOutlook(
    db,
    { today, from: start, through, tableThrough: through > end ? end : undefined },
    source,
    inputs.recurring,
  );
  function forecastThrough(
    last: CalendarDate,
    recurringInvoiceMonths: ReadonlyMap<string, ReadonlySet<string>>,
  ) {
    return buildCashflowForecast(
      source,
      {
        ...inputs,
        contractPayments: inputs.contractPayments?.filter((payment) => payment.plannedOn <= last),
        recurringInvoiceMonths,
      },
      { start: today, days: Math.max(0, daysBetween(today, last)) },
    );
  }
  const forecast = forecastThrough(through, (outlook.extended ?? outlook).recurringInvoiceMonths);
  // A later invoice can change which recurring item is suppressed. A contract
  // outside the table may also have a payment date inside it.
  const tableForecast =
    outlook.extended &&
    (inputs.recurring.some((item) => item.isActive) ||
      inputs.contractPayments?.some((payment) => payment.plannedOn > end))
      ? forecastThrough(end, outlook.recurringInvoiceMonths)
      : forecast;
  const actual = buildMonthlyCashflow(source, tableForecast, { actualFrom: start });
  const accounts = new Map(source.accounts.map((account) => [account.id, account]));
  const payrollEntries = new Set(
    source.entries.filter((entry) => entry.sourceKind === "payroll").map((entry) => entry.id),
  );
  const suppressed = tableForecast.notes.find((note) => note.kind === "recurringCoveredByPayroll");
  const overlappingContracts = tableForecast.notes.find(
    (note) => note.kind === "recurringCoveredByContract",
  );
  const events = (report: CashflowForecast) =>
    report.events.flatMap((event): CashPlanMovement[] => {
      if (event.amount === null) return [];
      if (event.contractId) {
        return [
          {
            key: `contract:${event.contractId}`,
            name: event.label,
            cashMonth: event.date.slice(0, 7),
            profitMonth: null,
            amount: event.amount,
            profit: 0n,
            accountId: event.accountId ?? null,
            segmentId: null,
            assumptionId: null,
            sourceHref: `/payables/contracts/${event.contractId}`,
          },
        ];
      }
      const account = event.accountId ? accounts.get(event.accountId) : undefined;
      const profit =
        event.kind === "recurring" && (account?.kind === "expense" || account?.kind === "revenue");
      const payrollEntry = event.entryId && payrollEntries.has(event.entryId);
      return [
        {
          key: payrollEntry ? "payroll:posted" : `${event.kind}:${event.label}`,
          name: payrollEntry ? "給与・給与関連の支払" : event.label,
          cashMonth: event.date.slice(0, 7),
          profitMonth: profit ? event.date.slice(0, 7) : null,
          amount: event.amount,
          profit: profit ? event.amount : 0n,
          accountId: account?.id ?? null,
          segmentId: null,
          assumptionId: null,
          sourceHref:
            event.kind === "recurring"
              ? "/settings/recurring"
              : event.kind === "deadline"
                ? "/calendar"
                : event.kind === "receivable"
                  ? "/receivables"
                  : event.kind === "payable"
                    ? "/payables"
                    : undefined,
        },
      ];
    });
  const automatic: CashPlanMovement[] = [...depreciation];
  for (const installment of inputs.contractPayments ?? []) {
    if (
      installment.posted ||
      installment.isAsset ||
      installment.plannedOn.slice(0, 7) < start.slice(0, 7)
    )
      continue;
    automatic.push({
      key: `contract:${installment.contractId}`,
      name: installment.label,
      cashMonth: null,
      profitMonth: installment.plannedOn.slice(0, 7),
      amount: 0n,
      profit: -installment.amount,
      accountId: installment.accountId,
      segmentId: installment.segmentId,
      assumptionId: null,
      sourceHref: `/payables/contracts/${installment.contractId}`,
    });
  }
  for (const entry of source.entries) {
    if (
      entry.entryDate.slice(0, 7) < start.slice(0, 7) ||
      entry.entryDate > through ||
      entry.kind === "closing"
    )
      continue;
    for (const line of entry.lines) {
      const account = accounts.get(line.accountId);
      if (!account || (account.kind !== "revenue" && account.kind !== "expense")) continue;
      automatic.push({
        key:
          entry.sourceKind === "payroll" ? `payroll:profit:${account.id}` : `profit:${account.id}`,
        name: account.name,
        cashMonth: null,
        profitMonth: entry.entryDate.slice(0, 7),
        profit: line.side === "credit" ? line.amount : -line.amount,
        amount: 0n,
        accountId: account.id,
        segmentId: line.segmentId,
        assumptionId: null,
        side: account.kind === "revenue" ? "income" : "expense",
      });
    }
  }
  const lines = readLines(plan?.lines ?? []);
  const closed = new Map<string, CashPlanClosedMonth>();
  const versionAmount = z.object({ closing: z.string().regex(/^-?\d+$/) });
  const versions = new Map(plan?.versions.map((version) => [version.key, version.values]));
  for (const [index, column] of actual.columns.entries()) {
    if (
      column.kind !== "actual" ||
      !source.fiscalYears.some(
        (year) =>
          year.startDate <= column.to &&
          column.to <= (year.lockedThrough ?? (year.status === "closed" ? year.endDate : "")),
      )
    )
      continue;
    const version = versionAmount.safeParse(versions.get(column.key));
    closed.set(column.key, {
      opening: column.opening,
      actual: column.closing,
      cashIn: actual.rows.find((row) => row.key === "in")?.values[index] ?? 0n,
      cashOut: actual.rows.find((row) => row.key === "out")?.values[index] ?? 0n,
      previousPlan: version.success ? BigInt(version.data.closing) : null,
    });
  }
  const planned = cashPlanAssumptionMovements(
    lines,
    { from: start.slice(0, 7), to: through.slice(0, 7) },
    (line, salary) =>
      insurance
        ? estimateCashPlanHiringCost(line.startMonth as YearMonth, salary, line.insured, insurance)
        : 0n,
    source.accounts.find(
      (account) => account.isActive && account.planningRole === "employer_insurance",
    )?.id ?? null,
  );
  const matchingLines = lines.map((line) =>
    line.partnerId
      ? { ...line, partnerId: outlook.canonicalPartners.get(line.partnerId) ?? line.partnerId }
      : line,
  );
  const manual = remainingAssumptionMovements(planned, matchingLines, source, today);
  const byId = new Map(matchingLines.map((line) => [line.id, line]));
  const overlaps = new Map<string, Set<string>>();
  function overlap(key: string, month: string) {
    const months = overlaps.get(key) ?? new Set<string>();
    months.add(month);
    overlaps.set(key, months);
  }
  const depreciationMonths = new Set(depreciation.map((move) => move.profitMonth));
  for (const move of planned) {
    if (!move.profitMonth || move.profitMonth > end.slice(0, 7)) continue;
    if (move.accountId === depreciation[0]?.accountId && depreciationMonths.has(move.profitMonth))
      overlap(move.key, move.profitMonth);
    const line = byId.get(move.assumptionId ?? "");
    if (
      line?.kind === "sale" &&
      line.partnerId &&
      outlook.sales.some(
        (sale) => sale.partnerId === line.partnerId && sale.month === move.profitMonth,
      )
    )
      overlap(move.key, move.profitMonth);
  }
  for (const payment of inputs.contractPayments ?? []) {
    if (
      payment.plannedOn <= end &&
      !payment.posted &&
      outlook.costs.some(
        (cost) => cost.partnerId === payment.partnerId && cost.month === payment.dueOn.slice(0, 7),
      )
    )
      overlap(`contract:${payment.contractId}`, payment.dueOn.slice(0, 7));
  }
  for (const item of inputs.recurring) {
    if (!item.isActive || item.amount >= 0n || !item.partnerId) continue;
    const dates = recurringOccurrences(item, { after: today, through: end });
    for (const date of dates) {
      const month = date.slice(0, 7);
      if (outlook.costs.some((cost) => cost.partnerId === item.partnerId && cost.month === month))
        overlap(`recurring:${item.name}`, month);
    }
  }
  const excludedReceipts = { count: 0, amount: 0n };
  for (const note of tableForecast.notes) {
    if (note.kind === "receivablesOverdue" || note.kind === "receivablesWithoutDate") {
      excludedReceipts.count += note.count;
      excludedReceipts.amount += note.amount;
    }
  }
  const hires = new Set(lines.filter((line) => line.kind === "hire").map((line) => line.id));
  const base = [...automatic, ...payroll, ...manual];
  const fullEvents = events(forecast);
  const tableEvents =
    tableForecast === forecast
      ? fullEvents.filter((move) => !move.cashMonth || move.cashMonth <= end.slice(0, 7))
      : events(tableForecast);
  function views(movements: CashPlanMovement[], sales: CashPlanMovement[], length: number) {
    const certain = [...movements, ...sales.filter((move) => move.layer !== "prospect")];
    const withProspects = [...certain, ...sales.filter((move) => move.layer === "prospect")];
    return {
      certainView: buildCashPlan(start, today, forecast.opening.total, certain, closed, length),
      prospectView: buildCashPlan(
        start,
        today,
        forecast.opening.total,
        withProspects,
        closed,
        length,
      ),
    };
  }
  const sales = options.customerDetail ? outlook.movements : summarizeOutlook(outlook.movements);
  const displayed = [
    ...tableEvents,
    ...base.filter((move) => !move.profitMonth || move.profitMonth <= end.slice(0, 7)),
  ];
  const visible = options.payrollDetail ? displayed : summarizePersonnel(displayed, hires);
  const { certainView, prospectView } = views(visible, sales, monthCount);
  const landingViews = outlook.extended
    ? views([...fullEvents, ...base], outlook.extended.movements, count)
    : { certainView, prospectView };
  function scenario(view: ReturnType<typeof buildCashPlan>, prospects: boolean) {
    const closing = view.columns.find(
      (column) => column.key === fiscalYear?.endDate.slice(0, 7),
    )?.closing;
    if (closing === null || closing === undefined) return null;
    // Keep the original account ids for the landing even when the table groups personnel.
    const movements =
      outlook.extended || options.payrollDetail
        ? view.movements
        : [
            ...displayed,
            ...outlook.movements.filter((move) => prospects || move.layer !== "prospect"),
          ];
    return { movements, closing };
  }
  const certain = scenario(landingViews.certainView, false);
  const withProspects = scenario(landingViews.prospectView, true);
  const landing =
    fiscalYear && certain && withProspects
      ? buildFiscalLanding({
          source,
          fiscalYear,
          today,
          previous,
          budget,
          payrollDetail: options.payrollDetail,
          certain,
          withProspects,
        })
      : null;
  return {
    source,
    landing,
    lines: options.payrollDetail ? lines : lines.filter((line) => line.kind !== "hire"),
    view: options.prospects ? prospectView : certainView,
    certainView,
    prospectView,
    undated: outlook.undated,
    prospectsWithoutDate: outlook.prospectsWithoutDate,
    recurringInvoiceOverlap: outlook.recurringInvoiceOverlap,
    hasProspects: outlook.hasProspects,
    overlaps: Object.fromEntries([...overlaps].map(([key, months]) => [key, [...months].sort()])),
    excludedReceipts,
    start,
    end,
    today,
    opening: forecast.opening.total,
    // Asked only when a payroll or a planned hire is left out of the plan.
    insuranceSettingsMissing:
      !insurance &&
      (lines.some((line) => line.kind === "hire") ||
        (await db.employee.count({ where: { payrollReady: true } })) > 0),
    suppressed: suppressed?.names ?? [],
    contractOverlap: overlappingContracts?.names ?? [],
    planId: plan?.id ?? null,
    revision: plan?.revision ?? 0,
  };
}

export async function captureCashPlanMonthStart(db: Db, now: Date = new Date()) {
  const today = todayInJapan(now);
  const tomorrow = addDays(today, 1);
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  // 14:50–14:59 UTC is 23:50–23:59 in Japan.
  if (!tomorrow.endsWith("-01") || minute < 14 * 60 + 50 || minute >= 15 * 60) return false;
  const key = tomorrow.slice(0, 7);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "cashPlan");
    const { plan } = await planRecord(tx);
    if (!plan || plan.versions.some((version) => version.key === key)) return false;
    // Include the next month when it is just beyond the saved plan's 12-month window.
    const forecast = await loadCashPlan(tx, today, undefined, 13, { payrollDetail: true });
    // A forecast without the payroll would be kept as the plan of the month.
    if (forecast.insuranceSettingsMissing) return false;
    const closing = forecast.certainView.columns.find((column) => column.key === key)?.closing;
    if (closing === null || closing === undefined) return false;
    const saved = await tx.cashPlanVersion.create({
      data: {
        id: newId(),
        planId: plan.id,
        kind: "month_start",
        key,
        createdAt: now,
        values: toAuditJson({ closing }),
      },
    });
    await appendAuditLog(tx, {
      actor: "system",
      action: "cash_plan_version.month_start",
      entity: "cash_plan_version",
      entityId: saved.id,
      after: saved,
    });
    return true;
  });
}

export const CASH_PLAN_TRANSFER_COLUMNS = [
  "種類",
  "名前",
  "向き",
  "毎月の額",
  "開始月",
  "終了月",
  "定額の増減",
  "増減率（万分率）",
  "決済までの月数",
  "科目",
  "セグメント",
  "取引先",
  "相手",
  "社会保険",
] as const;

export function cashPlanTransferRows(
  data: Pick<Awaited<ReturnType<typeof loadCashPlan>>, "source" | "lines">,
) {
  return data.lines.map((line) => [
    CASH_PLAN_KIND_LABELS[line.kind],
    line.name,
    line.direction === "in" ? "入金" : "出金",
    line.amount.toString(),
    line.startMonth,
    line.endMonth ?? "",
    line.growthYen.toString(),
    String(line.growthBps),
    String(line.timing),
    data.source.accounts.find((item) => item.id === line.accountId)?.name ?? "",
    data.source.segments.find((item) => item.id === line.segmentId)?.name ?? "",
    data.source.partners.find((item) => item.id === line.partnerId)?.name ?? "",
    line.counterparty ?? "",
    line.insured ? "あり" : "なし",
  ]);
}

function naturalKey(line: { name: string; kind: string; direction: string; startMonth: string }) {
  return JSON.stringify([line.kind, line.name, line.direction, line.startMonth]);
}

async function decodePlanTransfer(db: Db, text: string, start: CalendarDate, actor?: string) {
  if (text.length > 80_000) throw new SettingsError("一度に取り込める表の大きさを超えています");
  const rows = parseCsvTable(text, text.includes("\t") ? "\t" : ",");
  const header = rows.findIndex((row) =>
    CASH_PLAN_TRANSFER_COLUMNS.every((name, i) => row[i] === name),
  );
  const data = rows.slice(header + 1).filter((row) => row.some((cell) => cell.trim()));
  if (data.length === 0 || data.length > 100)
    throw new SettingsError("1〜100行の計画を貼り付けてください");
  const source = await loadReportSource(db);
  const findId = (items: readonly { id: string; name: string }[], name: string | undefined) => {
    if (!name) return null;
    const matches = items.filter((item) => item.name === name);
    const match = matches[0];
    if (matches.length !== 1 || !match) throw new SettingsError(`「${name}」を1件に特定できません`);
    return match.id;
  };
  const decoded = [];
  const keys = new Set<string>();
  for (const row of data) {
    const [
      kindLabel,
      name,
      direction,
      amount,
      startMonth,
      endMonth,
      growth,
      rate,
      timing,
      account,
      segment,
      partner,
      counterparty,
      insured,
    ] = row.map((cell) => cell.trim());
    const kind = CASH_PLAN_KINDS.find((key) => CASH_PLAN_KIND_LABELS[key] === kindLabel);
    if (
      !kind ||
      !name ||
      !amount ||
      !startMonth ||
      (direction !== "入金" && direction !== "出金")
    ) {
      throw new SettingsError("行の種類・名前・入出金・金額・開始月を確かめてください");
    }
    const value = await normalizedLine(
      db,
      {
        kind,
        name,
        direction: direction === "入金" ? "in" : "out",
        amount: amount.replaceAll(",", ""),
        startMonth,
        endMonth: endMonth || null,
        growthYen: growth?.replaceAll(",", "") || "0",
        growthBps: Number(rate || "0"),
        timing: timing ? Number(timing) : null,
        accountId: findId(source.accounts, account),
        segmentId: findId(source.segments, segment),
        partnerId: findId(source.partners, partner),
        counterparty: counterparty || null,
        insured: insured === "あり",
      },
      start,
      actor,
    );
    const key = naturalKey(value);
    if (keys.has(key))
      throw new SettingsError("同じ種類・名前・開始月・入出金の行が重複しています");
    keys.add(key);
    decoded.push(value);
  }
  return decoded;
}

async function planImportChanges(
  db: Db,
  text: string,
  plan: { id: string; startedOn: Date } | null,
  options: { actor?: string } & PayrollVisibility,
) {
  const rows = await decodePlanTransfer(
    db,
    text,
    plan ? fromDbDate(plan.startedOn) : todayInJapan(),
    options.actor,
  );
  requireHireAccess(
    rows.map(({ kind }) => kind),
    options,
  );
  const current = plan
    ? await db.cashPlanLine.findMany({ where: { planId: plan.id, deletedAt: null } })
    : [];
  return rows.map((row) => {
    const matches = current.filter((line) => naturalKey(line) === naturalKey(row));
    if (matches.length > 1)
      throw new SettingsError(`「${row.name}」に同じ名前と開始月の行があります`);
    const before = matches[0];
    const same =
      before &&
      Object.entries(row).every(([key, value]) => before[key as keyof typeof before] === value);
    return { row, before, same: Boolean(same) };
  });
}

export async function previewCashPlanImport(
  db: Db,
  text: string,
  options: { actor?: string } & PayrollVisibility = {},
) {
  const { plan } = await planRecord(db);
  const changes = await planImportChanges(db, text, plan, options);
  return {
    add: changes.filter(({ before }) => !before).length,
    update: changes.filter(({ before, same }) => before && !same).length,
    total: changes
      .reduce((sum, { row }) => sum + row.amount * (row.direction === "in" ? 1n : -1n), 0n)
      .toString(),
    revision: plan?.revision ?? 0,
  };
}

export async function importCashPlanLines(
  db: Db,
  text: string,
  revision: number,
  options: WriteOptions & PayrollVisibility,
) {
  return withCashPlanWrite(db, async (tx, plan) => {
    if (plan.revision !== revision)
      throw new SettingsError("計画が更新されました。取り込む内容を確認し直してください");
    const changes = await planImportChanges(tx, text, plan, options);
    const written = [];
    for (const { row, before, same } of changes) {
      if (same) continue;
      const after = before
        ? await tx.cashPlanLine.update({ where: { id: before.id }, data: row })
        : await tx.cashPlanLine.create({ data: { ...row, planId: plan.id, id: newId() } });
      written.push({ before, after });
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "cash_plan_line.import",
      entity: "cash_plan",
      entityId: plan.id,
      after: written,
    });
    return written.length;
  });
}

function summarizeOutlook(movements: readonly CashPlanMovement[]) {
  const totals = new Map<string, CashPlanMovement>();
  const recurring: CashPlanMovement[] = [];
  for (const move of movements) {
    if (move.layer === "recurring") {
      recurring.push(move);
      continue;
    }
    const key = JSON.stringify([
      move.layer,
      move.cashMonth,
      move.profitMonth,
      move.accountId,
      move.segmentId,
    ]);
    const { item: _, ...summary } = move;
    const total = totals.get(key) ?? { ...summary, amount: 0n, profit: 0n };
    total.amount += move.amount;
    total.profit += move.profit;
    totals.set(key, total);
  }
  return [...totals.values(), ...recurring];
}

function summarizePersonnel(movements: readonly CashPlanMovement[], hires: Set<string>) {
  const result: CashPlanMovement[] = [];
  const totals = new Map<string, CashPlanMovement>();
  for (const move of movements) {
    const hire = move.assumptionId && hires.has(move.assumptionId);
    if (!hire && !move.key.startsWith("payroll:")) {
      result.push(move);
      continue;
    }
    const key = hire ? "hire" : "payroll:summary";
    // A reversal keeps its own row in the cash view: the screen splits rows by sign there.
    const period = JSON.stringify([
      key,
      move.side,
      move.cashMonth,
      move.profitMonth,
      move.amount < 0n,
      move.profit < 0n,
    ]);
    const total = totals.get(period) ?? {
      key,
      name: hire ? "採用予定" : "給与・会社負担 合計",
      cashMonth: move.cashMonth,
      profitMonth: move.profitMonth,
      amount: 0n,
      profit: 0n,
      accountId: null,
      segmentId: null,
      assumptionId: null,
      side: move.side,
    };
    total.amount += move.amount;
    total.profit += move.profit;
    totals.set(period, total);
  }
  return [...result, ...totals.values()];
}
