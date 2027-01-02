import {
  listEmployees,
  previewPayrollPayment,
  previewPayrollRun,
  payrollAttendanceStatus,
  withholdingSlipValueFromRuleKey,
  type EmployeeRecord,
  type PayrollEntryPreview,
  type PayrollPaymentInput,
  type PayrollRunInput,
  type PayrollRowIssue,
  type PayrollScheduleRow,
  type PrismaClient,
} from "@niho-finance/db";
import { displayDate, getTaxCategory, type Money } from "@niho-finance/ledger";
import {
  calculateWage,
  parseYearMonth,
  compareYearMonths,
  lossMonthOf,
  premiumDueForMonth,
  yearMonthLabel,
  yearMonthOf,
  type PayrollCoverage,
  type PayrollRunItem,
  type PayrollTableIds,
  type WorkerKind,
  type YearMonth,
} from "@niho-finance/payroll";
import { formatYenDisplay } from "@/lib/format";

/*
 * What the payroll screens show, as text (amounts formatted with `formatYenDisplay`, a negative with
 * 「−」, 05-ui-ux §3.1): bigint stays on the server, client components get these views. Server-only
 * (it reads the repository).
 */

export interface EntryLineView {
  key: string;
  side: "debit" | "credit";
  /** 「2300 預り金」 */
  account: string;
  /** The sub-account or the wallet. */
  sub: string | null;
  amount: string;
  /** 税区分 and 税額, `null` for 対象外. */
  tax: string | null;
}

export interface EntryView {
  description: string;
  entryDate: string;
  lines: EntryLineView[];
  debitTotal: string;
  creditTotal: string;
}

export function toEntryView(entry: PayrollEntryPreview): EntryView {
  return {
    description: entry.description,
    entryDate: displayDate(entry.entryDate),
    lines: entry.lines.map((line, index) => {
      const category =
        line.taxCategoryCode === "na"
          ? null
          : (getTaxCategory(line.taxCategoryCode)?.name ?? "税区分");
      return {
        key: `${index}`,
        side: line.side,
        account: `${line.accountCode} ${line.accountName}`,
        sub: line.subAccountName,
        amount: formatYenDisplay(line.amount),
        tax:
          category === null
            ? null
            : line.taxAmount > 0n
              ? `${category} · 税額 ${formatYenDisplay(line.taxAmount)}`
              : category,
      };
    }),
    debitTotal: formatYenDisplay(entry.debitTotal),
    creditTotal: formatYenDisplay(entry.creditTotal),
  };
}

/**
 * 「健康保険 · 介護あり（40〜64 歳） · 厚生年金 · 雇用保険」: what applies to the person in the premium
 * month (22-payroll §2.9, §6.3). `employee` (the master data) explains why something does not
 * apply; without it (a confirmed run) only the result is told.
 */
export function coverageNotes(
  coverage: PayrollCoverage,
  kind: WorkerKind,
  premiumMonth: YearMonth,
  employee: Pick<EmployeeRecord, "socialInsured" | "insuredFrom" | "leftOn"> | null,
  /** 退職者の最後の給与で併せて控除する退職月 (22-payroll §12.3). */
  extraPremiumMonth: YearMonth | null = null,
): string[] {
  const notes: string[] = [];
  const insuredFrom = employee?.socialInsured ? employee.insuredFrom : null;
  if (employee && !employee.socialInsured) {
    notes.push("社会保険なし");
  } else if (
    employee?.leftOn &&
    !premiumDueForMonth(employee.leftOn, premiumMonth, employee.insuredFrom)
  ) {
    notes.push(
      `社会保険なし（${displayDate(employee.leftOn)} 退職・${yearMonthLabel(lossMonthOf(employee.leftOn))}に資格喪失）`,
    );
  } else if (insuredFrom && compareYearMonths(yearMonthOf(insuredFrom), premiumMonth) > 0) {
    notes.push(
      `社会保険は ${yearMonthLabel(yearMonthOf(insuredFrom))}分から（資格取得日 ${displayDate(insuredFrom)}）`,
    );
  } else if (!coverage.health && !coverage.pension && !employee) {
    notes.push("社会保険なし");
  } else {
    notes.push(
      coverage.health ? "健康保険" : employee ? "健康保険なし（75 歳以上）" : "健康保険なし",
    );
    if (coverage.care) notes.push("介護あり（40〜64 歳）");
    notes.push(
      coverage.pension ? "厚生年金" : employee ? "厚生年金なし（70 歳以上）" : "厚生年金なし",
    );
  }
  if (extraPremiumMonth) {
    notes.push(`退職月の ${yearMonthLabel(extraPremiumMonth)}分の社会保険料も控除（最後の給与）`);
  }
  if (kind === "employee") notes.push(coverage.employment ? "雇用保険" : "雇用保険なし");
  return notes;
}

/** The result of one person (22-payroll §6.3: 総支給 … 差引支給額). */
export interface RunItemResultView {
  employeeId: string;
  name: string;
  kind: WorkerKind;
  grossPay: string;
  /** 健保・厚年の本人分（調整後） */
  socialInsurance: string;
  /** 「健保 12,345 · 厚年 23,456 · 調整 −100」 */
  socialInsuranceDetail: string;
  /** `null`: not insured. */
  employmentInsurance: string | null;
  withholdingBase: string;
  /** 源泉所得税（調整後） */
  incomeTax: string;
  /** 「税額表 5,000 · 調整 −300」 when adjusted. */
  incomeTaxDetail: string | null;
  residentTax: string;
  totalDeductions: string;
  netPay: string;
  coverageNotes: string[];
  basePay: string;
  commutePay: string;
  taxableCommute?: string;
  proration: string | null;
  allowances: { id: string; name: string; amount: string; nonzero: boolean }[];
  attendanceNotes: string[];
  /** 基本給 computed from the attendance, before 課税支給の訂正; `null` when it was typed in. */
  calculatedBase: string | null;
  overtimePay: string;
  yearEndDelta?: Money;
}

function adjustmentText(amount: Money): string {
  return amount > 0n ? `+${formatYenDisplay(amount)}` : formatYenDisplay(amount);
}

export function toItemResultView(
  item: PayrollRunItem,
  notes: string[],
  yearEndDelta: Money = 0n,
): RunItemResultView {
  const { result } = item;
  const health = result.socialInsurance.health.employee;
  const pension = result.socialInsurance.pension.employee;
  const socialAdjustment = result.adjustments.socialInsurance;
  const taxAdjustment = result.adjustments.incomeTax;
  const breakdown = item.input.breakdown;
  const proration = breakdown?.proration;
  const wage =
    breakdown?.wage && breakdown.attendance
      ? calculateWage(breakdown.wage, breakdown.attendance)
      : null;
  return {
    employeeId: item.employeeId,
    name: item.name,
    kind: item.kind,
    grossPay: formatYenDisplay(result.grossPay),
    socialInsurance: formatYenDisplay(result.socialInsuranceEmployeeTotal),
    socialInsuranceDetail: [
      `健保 ${formatYenDisplay(health)}`,
      `厚年 ${formatYenDisplay(pension)}`,
      result.extraPremium
        ? `${yearMonthLabel(result.extraPremium.premiumMonth)}分（退職月） ${formatYenDisplay(result.extraPremium.socialInsurance.employeeTotal)}`
        : null,
      socialAdjustment !== 0n ? `調整 ${adjustmentText(socialAdjustment)}` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    employmentInsurance: result.employmentInsurance
      ? formatYenDisplay(result.employmentInsurance.employee)
      : null,
    withholdingBase: formatYenDisplay(result.withholdingBase),
    incomeTax: formatYenDisplay(result.incomeTaxTotal),
    incomeTaxDetail:
      taxAdjustment !== 0n
        ? `税額表 ${formatYenDisplay(result.incomeTax)} · 調整 ${adjustmentText(taxAdjustment)}`
        : null,
    residentTax: formatYenDisplay(result.residentTax),
    totalDeductions: formatYenDisplay(result.totalDeductions + yearEndDelta),
    netPay: formatYenDisplay(result.netPay - yearEndDelta),
    ...(yearEndDelta !== 0n ? { yearEndDelta } : {}),
    coverageNotes: notes,
    ...(breakdown?.taxableCommute
      ? { taxableCommute: formatYenDisplay(breakdown.taxableCommute) }
      : {}),
    commutePay: formatYenDisplay(breakdown?.commutePay ?? item.input.nonTaxablePay),
    basePay: formatYenDisplay(breakdown?.basePay ?? item.input.taxablePay),
    proration:
      proration && proration.days !== proration.total
        ? `日割り ${proration.days}/${proration.total} 日`
        : null,
    attendanceNotes: breakdown?.attendanceNotes ?? [],
    calculatedBase: wage && formatYenDisplay(wage.basePay),
    overtimePay: (
      breakdown?.allowances.find(({ id }) => id === "attendance-overtime")?.amount ?? 0n
    ).toString(),
    allowances: (breakdown?.allowances ?? []).map(({ id, name, kind, amount }) => ({
      id,
      name,
      amount: formatYenDisplay(kind === "deduction" ? -amount : amount),
      nonzero: amount !== 0n,
    })),
  };
}

export interface ScheduleItemView {
  key: string;
  categoryLabel: string;
  title: string;
  dueDate: string;
  amount: string;
  /** The deadline's total with other runs, when it is more than this run's share. */
  scheduledTotal: string | null;
}

export interface RunTotalsView {
  headcount: number;
  grossPay: string;
  totalDeductions: string;
  netPay: string;
  employerTotal: string;
}

/** 支給の計算 (§6.3): everything below the inputs, and what 確定 sends back. */
export type RunPreviewView = {
  attendance?: Awaited<ReturnType<typeof payrollAttendanceStatus>>;
} & (
  | CompleteRunPreviewView
  | {
      kind: "partial";
      items: RunItemResultView[];
      issues: PayrollRowIssue[];
    }
);

interface CompleteRunPreviewView {
  kind: "complete";
  /** 「2026 年 11 月分」 */
  premiumMonthLabel: string;
  items: RunItemResultView[];
  differences: ReturnType<typeof runDifferences>;
  digest: string;
  officerWarnings: string[];
  revisionCount: number;
  revisionPeople: { id: string; name: string }[];
  tableTitles: string[];
  totals: RunTotalsView;
  entries: { pay: EntryView; employer: EntryView | null };
  schedule: ScheduleItemView[];
  /** Sent back with 確定 so that it computes with the same table versions. */
  tableIds: PayrollTableIds;
  /** The totals 確定 expects (whole yen as digits). */
  expected: { grossPay: string; netPay: string; employerTotal: string };
}

export function tableTitles(tables: {
  withholding: { title: string };
  kenpo: { title: string };
  pension: { title: string };
  employment: { title: string } | null;
}): string[] {
  return [tables.withholding, tables.kenpo, tables.pension, tables.employment]
    .filter((table): table is { title: string } => table !== null)
    .map((table) => table.title);
}

export function runDifferences(current: PayrollRunItem[], previous: PayrollRunItem[] | null) {
  if (!previous) return null;
  const prior = new Map(previous.map((item) => [item.employeeId, item]));
  const currentIds = new Set(current.map(({ employeeId }) => employeeId));
  const amountFor = (item: PayrollRunItem, id: string) => {
    const entry = item.input.breakdown?.allowances.find((item) => item.id === id);
    if (!entry) return 0n;
    return entry.kind === "payment" ? entry.amount : -entry.amount;
  };
  type Change = { label: string; before?: string; after?: string; delta?: string; reason?: string };
  const people = current.flatMap<{ employeeId: string; name: string; changes: Change[] }>(
    (item) => {
      const old = prior.get(item.employeeId);
      if (!old)
        return [
          { employeeId: item.employeeId, name: item.name, changes: [{ label: "前月の支給なし" }] },
        ];
      const difference = (label: string, after: Money, before: Money, reason?: string) =>
        after === before
          ? []
          : [
              {
                label,
                before: formatYenDisplay(before),
                after: formatYenDisplay(after),
                delta: adjustmentText(after - before),
                reason,
              },
            ];
      const items = new Map(
        [
          ...(old.input.breakdown?.allowances ?? []),
          ...(item.input.breakdown?.allowances ?? []),
        ].map(({ id, name, fixed }) => [id, { name, fixed }]),
      );
      const sameSmr =
        old.input.standardRemuneration.health === item.input.standardRemuneration.health &&
        old.input.standardRemuneration.pension === item.input.standardRemuneration.pension;
      const proration = item.input.breakdown?.proration;
      const prorated = proration && proration.days < proration.total;
      const changes = [
        ...difference(
          "基本給",
          item.input.breakdown?.basePay ?? item.input.taxablePay,
          old.input.breakdown?.basePay ?? old.input.taxablePay,
          prorated && !item.input.breakdown?.wage ? "日割り" : "支給額の変更",
        ),
        ...difference(
          "通勤手当",
          item.input.breakdown?.commutePay ?? item.input.nonTaxablePay,
          old.input.breakdown?.commutePay ?? old.input.nonTaxablePay,
          prorated && !item.input.breakdown?.wage?.commuteDaily ? "日割り" : "支給額の変更",
        ),
        ...[...items].flatMap(([id, { name, fixed }]) =>
          difference(
            name,
            amountFor(item, id),
            amountFor(old, id),
            fixed && prorated ? "日割り" : fixed ? "既定額の変更" : "当月の変動額",
          ),
        ),
        ...difference(
          "健康保険の標準報酬月額",
          item.input.standardRemuneration.health,
          old.input.standardRemuneration.health,
        ),
        ...difference(
          "厚生年金の標準報酬月額",
          item.input.standardRemuneration.pension,
          old.input.standardRemuneration.pension,
        ),
        ...difference(
          "社会保険料",
          item.result.socialInsuranceEmployeeTotal,
          old.result.socialInsuranceEmployeeTotal,
          item.adjustmentNote ?? (sameSmr ? "料率・適用月・加入区分" : "標準報酬月額の変更"),
        ),
        ...difference(
          "雇用保険料",
          item.result.employmentInsurance?.employee ?? 0n,
          old.result.employmentInsurance?.employee ?? 0n,
        ),
        ...difference(
          "源泉所得税",
          item.result.incomeTaxTotal,
          old.result.incomeTaxTotal,
          item.adjustmentNote ?? undefined,
        ),
        ...difference("住民税", item.result.residentTax, old.result.residentTax),
      ];
      return changes.length ? [{ employeeId: item.employeeId, name: item.name, changes }] : [];
    },
  );
  const same = current.length - people.length;
  for (const old of previous) {
    if (!currentIds.has(old.employeeId)) {
      people.push({
        employeeId: old.employeeId,
        name: old.name,
        changes: [{ label: "今月の支給なし" }],
      });
    }
  }
  const gross = (items: PayrollRunItem[]) =>
    items.reduce((sum, item) => sum + item.result.grossPay, 0n);
  return { people, same, grossDifference: adjustmentText(gross(current) - gross(previous)) };
}

/** `previewPayrollRun` as the form shows it; coverage notes from the employees' master data. */
export async function loadRunPreview(
  db: PrismaClient,
  input: PayrollRunInput,
): Promise<RunPreviewView> {
  const preview = await previewPayrollRun(db, input);
  const employees = new Map((await listEmployees(db)).map((employee) => [employee.id, employee]));
  const items = preview.items.map((item) =>
    toItemResultView(
      item,
      coverageNotes(
        item.input.coverage,
        item.kind,
        preview.premiumMonth,
        employees.get(item.employeeId) ?? null,
        item.input.extraPremium?.premiumMonth ?? null,
      ),
    ),
  );
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { attendanceEnabled: true },
  });
  const enabled = company?.attendanceEnabled ?? false;
  const status =
    enabled || preview.items.some((i) => i.input.breakdown?.attendance)
      ? await payrollAttendanceStatus(
          db,
          parseYearMonth(String(input.payMonth)),
          [
            ...items.map((i) => i.employeeId),
            ...(preview.kind === "partial" ? preview.issues.map((i) => i.employeeId) : []),
          ],
          enabled,
        )
      : undefined;
  const attendance = enabled || status?.periods.length ? status : undefined;
  if (preview.kind === "partial")
    return { kind: "partial", items, issues: preview.issues, attendance };
  return {
    kind: "complete",
    attendance,
    premiumMonthLabel: `${yearMonthLabel(preview.premiumMonth)}分`,
    differences: runDifferences(preview.items, preview.previous),
    digest: preview.digest,
    officerWarnings: preview.officerWarnings,
    revisionCount: preview.revisionCandidates.length,
    revisionPeople: preview.revisionCandidates.map(({ employeeId, name }) => ({
      id: employeeId,
      name,
    })),
    items,
    tableTitles: tableTitles(preview.tables),
    totals: {
      headcount: preview.totals.headcount,
      grossPay: formatYenDisplay(preview.totals.grossPay),
      totalDeductions: formatYenDisplay(preview.totals.totalDeductions),
      netPay: formatYenDisplay(preview.totals.netPay),
      employerTotal: formatYenDisplay(preview.totals.employerTotal),
    },
    entries: {
      pay: toEntryView(preview.entries.pay),
      employer: preview.entries.employer ? toEntryView(preview.entries.employer) : null,
    },
    schedule: preview.schedule.map((row) => ({
      key: row.ruleKey,
      categoryLabel: row.categoryLabel,
      title: row.title,
      dueDate: displayDate(row.dueDate),
      amount: formatYenDisplay(row.amount),
      scheduledTotal:
        row.scheduledTotal !== row.amount ? formatYenDisplay(row.scheduledTotal) : null,
    })),
    tableIds: preview.tableIds,
    expected: {
      grossPay: String(preview.expected.grossPay),
      netPay: String(preview.expected.netPay),
      employerTotal: String(preview.expected.employerTotal),
    },
  };
}

/** 対象 of a deadline: the part in brackets of its title (「2026 年 12 月支給分」). */
export function scheduleTarget(title: string): string {
  return /（([^（）]+)）$/.exec(title)?.[1] ?? title;
}

/** One row of 納付の予定 (§6.6) for the client table. */
export interface ScheduleRowView {
  id: string;
  defaultWalletId: string | null;
  isSocialInsurance: boolean;
  withholdingPeriod?: string;
  categoryLabel: string;
  title: string;
  target: string;
  dueDate: string;
  /** For the 期限超過 state: `YYYY-MM-DD`. */
  dueDateValue: string;
  amount: string;
  /** 「本人分 n · 会社分 m」 for 社会保険料. */
  breakdown: string | null;
  completed: boolean;
  completedAt: string | null;
  paymentEntry: { id: string; no: number } | null;
}

/**
 * 源泉所得税 with a 年末調整's settlement (22-payroll §11.4): 「納付なし。過納 n 円は翌月以降の源泉所得税
 * から充当」 when the refund is larger, the refund taken from an earlier deadline, or that the
 * settlement is in it.
 */
function withholdingNote(row: PayrollScheduleRow): string | null {
  if (row.category !== "withholding") return null;
  const notes: string[] = [];
  if (row.refundCarried > 0n) {
    notes.push(
      `納付なし。過納 ${formatYenDisplay(row.refundCarried)} 円は翌月以降の源泉所得税から充当`,
    );
  } else if (row.refundApplied > 0n) {
    notes.push(`前の納付の過納 ${formatYenDisplay(row.refundApplied)} 円を充当`);
  }
  if (row.yearEndMonths.length > 0) notes.push("年末調整の精算を含む");
  return notes.length > 0 ? notes.join(" · ") : null;
}

export function toScheduleRowView(
  row: PayrollScheduleRow,
  formatTime: (date: Date) => string,
  defaultWalletId: string | null = null,
): ScheduleRowView {
  const withholdingPeriod = withholdingSlipValueFromRuleKey(row.ruleKey);
  return {
    ...(withholdingPeriod ? { withholdingPeriod } : {}),
    id: row.id,
    defaultWalletId,
    isSocialInsurance: row.category === "social_insurance",
    categoryLabel: row.categoryLabel,
    title: row.title,
    target: scheduleTarget(row.title),
    dueDate: displayDate(row.dueDate),
    dueDateValue: row.dueDate,
    amount: formatYenDisplay(row.amount),
    breakdown:
      row.category === "social_insurance"
        ? `本人分 ${formatYenDisplay(row.withheld)} · 会社分 ${formatYenDisplay(row.employer)}`
        : withholdingNote(row),
    completed: row.completedAt !== null,
    completedAt: row.completedAt ? formatTime(row.completedAt) : null,
    paymentEntry: row.paymentEntry ? { id: row.paymentEntry.id, no: row.paymentEntry.no } : null,
  };
}

/** 納付を登録 の確認 (§5.4). */
export interface PaymentPreviewView {
  scheduled: string;
  paid: string;
  /** paid − scheduled when not 0 (社会保険料 only), on 5220 法定福利費. */
  difference: string | null;
  entry: EntryView;
}

export async function loadPaymentPreview(
  db: PrismaClient,
  input: PayrollPaymentInput,
): Promise<PaymentPreviewView> {
  const preview = await previewPayrollPayment(db, input);
  return {
    scheduled: formatYenDisplay(preview.item.amount),
    paid: formatYenDisplay(preview.paid),
    difference: preview.difference !== 0n ? adjustmentText(preview.difference) : null,
    entry: toEntryView(preview.entry),
  };
}
