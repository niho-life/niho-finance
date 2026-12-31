import {
  FILING_DEADLINE_KEY,
  FILING_PREPARATION,
  normalizeStatementSettings,
} from "@niho-finance/reports";
import { withholdingSlipValueFromRuleKey } from "./withholding-slip";
import {
  addDays,
  isFoundingYear,
  firstFiscalYear,
  addMonthsClamped as addMonths,
  compareDates,
  corporateTaxDueDate,
  dateParts,
  daysBetween,
  FEE_WITHHOLDING_CALENDAR_PREFIX,
  formatYen,
  lastDayOfMonth,
  monthsAfterInclusive,
  parseCalendarDate,
  SIMPLIFIED_TAX_SALES_LIMIT,
  exceedsSpecificLimit,
  type ConsumptionTaxAssessment,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { CalendarItem, CalendarItemKind, Prisma } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { loadConsumptionTaxAssessments } from "./consumption-tax-assessment";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import {
  getLaborInsuranceSettings,
  LABOR_INSURANCE_FILING_PREFIX,
  laborRenewalHref,
  showLaborRenewals,
  RENEWAL_PREFIX,
  syncInitialLaborFilings,
} from "./labor-insurance";
import { newId } from "./ids";
import { isPayrollCalendarItem } from "./payroll-privacy";
import {
  getCompany,
  listFiscalYears,
  proposeNextFiscalYear,
  requireCompanyRow,
  type WriteOptions,
} from "./settings";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

/*
 * Tax and legal deadlines generated from the fiscal years (07-operations §4), and the reminder
 * mail selection (7 days before, on the due date, overdue). Dates are nominal: nothing is moved
 * for weekends or holidays, so a reminder is early rather than late. The payments of a pay run
 * (withholding tax, monthly or under the special rule; resident tax; social insurance) are not
 * generated here: the payroll adds them when a run is confirmed (22-payroll §7.1).
 */

export interface CalendarRuleInput {
  company: {
    foundedOn: CalendarDate;
    firstSocialInsuredOn?: CalendarDate | null;
    electronicBooksNoticeFiledOn?: CalendarDate | null;
    electronicBooksNoticeOptedOut?: boolean;
  };
  fiscalYear: {
    id: string;
    no: number;
    startDate: CalendarDate;
    endDate: CalendarDate;
    shareholdersMeetingOn?: CalendarDate | null;
    announcementPublishedOn?: CalendarDate | null;
  };
}

export interface CalendarRule {
  /** Stored as `CalendarItem.ruleKey` (unique per fiscal year). */
  key: string;
  kind: CalendarItemKind;
  title: string;
  note?: string;
  /** The due date in this fiscal year, or `null` when the rule has no item in it. */
  due(input: CalendarRuleInput): CalendarDate | null;
}

export interface BuiltCalendarItem {
  ruleKey: string;
  kind: CalendarItemKind;
  title: string;
  dueDate: CalendarDate;
  note: string | null;
  /** When present, completion follows the saved date in 決算書の設定. */
  completedOn?: CalendarDate | null;
}

function calendarDate(year: number, month: number, day: number): CalendarDate {
  const yyyy = String(year).padStart(4, "0");
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return parseCalendarDate(`${yyyy}-${mm}-${dd}`);
}

function earlier(a: CalendarDate, b: CalendarDate): CalendarDate {
  return a < b ? a : b;
}

/** The day with this month and day inside the fiscal year (a year has at most one), or `null`. */
function dayInFiscalYear(
  fiscalYear: CalendarRuleInput["fiscalYear"],
  month: number,
  day: number,
): CalendarDate | null {
  const first = dateParts(fiscalYear.startDate).year;
  const last = dateParts(fiscalYear.endDate).year;
  for (let year = first; year <= last; year += 1) {
    const date = calendarDate(year, month, day);
    if (date >= fiscalYear.startDate && date <= fiscalYear.endDate) return date;
  }
  return null;
}

/** The last day of the n-th month of the fiscal year (the starting month is the first). */
function endOfFiscalMonth(fiscalYear: CalendarRuleInput["fiscalYear"], n: number): CalendarDate {
  const { year, month } = dateParts(fiscalYear.startDate);
  const target = dateParts(addMonths(calendarDate(year, month, 1), n - 1));
  return lastDayOfMonth(target.year, target.month);
}

/** Founding filings exist in 第 1 期 only; `due` gets the founding date. */
function foundingYearOnly(
  due: (foundedOn: CalendarDate, input: CalendarRuleInput) => CalendarDate,
): CalendarRule["due"] {
  return (input) =>
    isFoundingYear(input.fiscalYear, input.company.foundedOn)
      ? due(input.company.foundedOn, input)
      : null;
}

/** The rules, in the order of 07-operations §4. Keys never change once released (stored rows). */
export const ELECTRONIC_BOOKS_NOTICE_KEY = "annual.electronic-books-notice";
export const STATEMENTS_APPROVAL_KEY = "annual.shareholders-meeting";
export const FINANCIAL_STATEMENT_ANNOUNCEMENT_KEY = "annual.financial-statement-announcement";
const ELECTRONIC_BOOKS_NOTICE_TITLE =
  "国税関係帳簿の電磁的記録等による保存等に係る過少申告加算税の特例の適用を受ける旨の届出書（税務署）";
export const ELECTRONIC_BOOKS_NOTICE_HREF = "/settings/company#electronic-books-notice";
/** 算定基礎届. The key once carried the withholding tax too (22-payroll §7.1): kept, as keys are. */
export const ASSESSMENT_KEY = "annual.withholding-special-jul";
const SOCIAL_INSURANCE_APPLICATION_KEY = "founding.social-insurance-application";
const SOCIAL_INSURANCE_APPLICATION_TITLE = "健康保険・厚生年金 新規適用届（年金事務所）";
const SOCIAL_INSURANCE_APPLICATION_NOTE = "役員報酬を払う場合";

function electronicBooksNoticeDue({ company, fiscalYear }: CalendarRuleInput): CalendarDate | null {
  if (company.electronicBooksNoticeFiledOn || company.electronicBooksNoticeOptedOut) return null;
  return corporateTaxDueDate(fiscalYear.endDate);
}

export const CALENDAR_RULES: readonly CalendarRule[] = [
  // 第 1 期: counted from the founding date.
  {
    key: "founding.establishment-notice-tax-office",
    kind: "filing",
    title: "法人設立届出書（税務署）",
    due: foundingYearOnly((foundedOn) => monthsAfterInclusive(foundedOn, 2)),
  },
  {
    key: "founding.blue-return-application",
    kind: "filing",
    title: "青色申告承認申請書（税務署）",
    note: "少額減価償却資産の特例の前提。最優先",
    // The day before the earlier of "3 months after founding" and the end of 第 1 期.
    due: foundingYearOnly((foundedOn, input) =>
      addDays(earlier(addMonths(foundedOn, 3), input.fiscalYear.endDate), -1),
    ),
  },
  {
    key: "founding.salary-office-notice",
    kind: "filing",
    title: "給与支払事務所等の開設届出書（税務署）",
    due: foundingYearOnly((foundedOn) => addMonths(foundedOn, 1)),
  },
  {
    key: "founding.withholding-special-application",
    kind: "filing",
    title: "源泉所得税の納期の特例の承認申請（税務署）",
    note: "提出翌月から適用",
    due: foundingYearOnly((foundedOn) => addMonths(foundedOn, 1)),
  },
  {
    key: SOCIAL_INSURANCE_APPLICATION_KEY,
    kind: "filing",
    title: SOCIAL_INSURANCE_APPLICATION_TITLE,
    note: SOCIAL_INSURANCE_APPLICATION_NOTE,
    due: ({ company, fiscalYear }) => {
      const firstInsuredOn = company.firstSocialInsuredOn;
      if (firstInsuredOn) {
        return firstInsuredOn >= fiscalYear.startDate && firstInsuredOn <= fiscalYear.endDate
          ? addDays(firstInsuredOn, 5)
          : null;
      }
      return isFoundingYear(fiscalYear, company.foundedOn) ? addDays(company.foundedOn, 5) : null;
    },
  },
  {
    key: "founding.local-notice-city",
    kind: "filing",
    title: "法人設立・開設届出書（市役所）",
    due: foundingYearOnly((foundedOn) => addDays(foundedOn, 30)),
  },
  {
    key: "founding.local-notice-prefecture",
    kind: "filing",
    title: "法人設立・開設届出書（県税事務所）",
    due: foundingYearOnly((foundedOn) => addMonths(foundedOn, 2)),
  },
  {
    key: "founding.prescheduled-salary-notice",
    kind: "filing",
    title: "事前確定届出給与に関する届出書（税務署）",
    note: "役員に賞与を出す場合",
    due: foundingYearOnly((foundedOn) => monthsAfterInclusive(foundedOn, 2)),
  },
  {
    key: "founding.invoice-registration",
    kind: "filing",
    title: "適格請求書発行事業者の登録申請（税務署）",
    note: "設立日に遡って登録する場合",
    due: foundingYearOnly((_foundedOn, input) => input.fiscalYear.endDate),
  },
  {
    key: "founding.simplified-tax-election",
    kind: "filing",
    title: "簡易課税制度選択届出書（税務署）",
    due: foundingYearOnly((_foundedOn, input) => input.fiscalYear.endDate),
  },
  {
    key: "founding.depreciation-method-notice",
    kind: "filing",
    title: "減価償却資産の償却方法の届出書（税務署）",
    note: "定額法にしたい資産がある場合",
    due: foundingYearOnly((_foundedOn, input) => addMonths(input.fiscalYear.endDate, 2)),
  },

  ...FILING_PREPARATION.map(({ key, label }): CalendarRule => ({
    key,
    title: label,
    kind: "filing",
    due: foundingYearOnly((_foundedOn, input) => addMonths(input.fiscalYear.endDate, 2)),
  })),

  // Every fiscal year.
  {
    key: ELECTRONIC_BOOKS_NOTICE_KEY,
    title: ELECTRONIC_BOOKS_NOTICE_TITLE,
    kind: "filing",
    due: electronicBooksNoticeDue,
  },
  {
    key: FILING_DEADLINE_KEY,
    kind: "filing",
    title: "確定申告の受信通知（法人税・地方税・課税期の消費税）",
    due: (input) => addMonths(input.fiscalYear.endDate, 2),
  },
  {
    key: STATEMENTS_APPROVAL_KEY,
    kind: "meeting",
    title: "計算書類の承認（株主総会・書面決議）",
    note: "申告の前に承認日を記録",
    due: (input) => corporateTaxDueDate(input.fiscalYear.endDate),
  },
  {
    key: "annual.tax-return",
    kind: "filing",
    title: "法人税等の申告と納付",
    note: "法人税・地方法人税・法人住民税・法人事業税。消費税は課税事業者の場合",
    due: (input) => corporateTaxDueDate(input.fiscalYear.endDate),
  },
  {
    key: FINANCIAL_STATEMENT_ANNOUNCEMENT_KEY,
    kind: "filing",
    title: "決算公告（自社）",
    note: "計算書類の承認後、遅滞なく掲載",
    due: ({ fiscalYear }) =>
      fiscalYear.shareholdersMeetingOn ? addDays(fiscalYear.shareholdersMeetingOn, 1) : null,
  },
  // The withholding tax under the special rule (1/20, and 7/10 before) is the payroll's
  // (22-payroll §7.1): `annual.withholding-special-jan` is gone, and the sync deletes its open items.
  {
    key: "annual.legal-records",
    kind: "filing",
    title: "法定調書合計表・給与支払報告書・償却資産申告書（税務署・市区町村）",
    due: (input) => dayInFiscalYear(input.fiscalYear, 1, 31),
  },
  {
    key: ASSESSMENT_KEY,
    kind: "filing",
    title: "算定基礎届（年金事務所）",
    note: "社会保険の適用事業所の場合",
    due: (input) => dayInFiscalYear(input.fiscalYear, 7, 10),
  },
  {
    key: "annual.interim-return",
    kind: "filing",
    title: "法人税・消費税の中間申告（税務署）",
    note: "前期の税額が一定額を超えた場合",
    // From 第 2 期: the end of the 8th month of the year (11-30 for a year starting on 04-01).
    due: (input) => (input.fiscalYear.no >= 2 ? endOfFiscalMonth(input.fiscalYear, 8) : null),
  },
];

/** The items the rules give for one fiscal year (pure). */
export function buildCalendarItems(input: CalendarRuleInput): BuiltCalendarItem[] {
  const items: BuiltCalendarItem[] = [];
  for (const rule of CALENDAR_RULES) {
    const dueDate = rule.due(input);
    if (dueDate === null) continue;
    items.push({
      ruleKey: rule.key,
      kind: rule.kind,
      title: rule.title,
      dueDate,
      note: rule.note ?? null,
      ...(rule.key === STATEMENTS_APPROVAL_KEY &&
      input.fiscalYear.shareholdersMeetingOn !== undefined
        ? { completedOn: input.fiscalYear.shareholdersMeetingOn }
        : rule.key === FINANCIAL_STATEMENT_ANNOUNCEMENT_KEY &&
            input.fiscalYear.announcementPublishedOn !== undefined
          ? { completedOn: input.fiscalYear.announcementPublishedOn }
          : {}),
    });
  }
  return items;
}

/** Stable ordering for equal-day checklist entries: approval before filing, announcement after. */
export function compareCalendarItems(
  a: Pick<CalendarListItem, "dueDate" | "title" | "statementTask">,
  b: Pick<CalendarListItem, "dueDate" | "title" | "statementTask">,
): number {
  const order = (item: Pick<CalendarListItem, "title" | "statementTask">) =>
    item.statementTask === "approval"
      ? 0
      : item.title === "法人税等の申告と納付"
        ? 1
        : item.statementTask === "announcement"
          ? 2
          : 3;
  return (
    compareDates(a.dueDate, b.dueDate) ||
    order(a) - order(b) ||
    a.title.localeCompare(b.title, "ja")
  );
}

function consumptionTaxFilings(
  assessment: ConsumptionTaxAssessment | undefined,
  previous: ConsumptionTaxAssessment | undefined,
  yearNo: number,
  previousEnd: CalendarDate,
  previousMethod?: string,
): BuiltCalendarItem[] {
  if (!assessment?.taxable || yearNo === 1) return [];
  const items: BuiltCalendarItem[] = [];
  const filing = assessment.basis?.exceedsLimit
    ? { key: "basis", label: "基準期間用", end: assessment.basis.ranges.at(-1)!.endDate }
    : assessment.specific && exceedsSpecificLimit(assessment.specific)
      ? { key: "specific", label: "特定期間用", end: assessment.specific.range.endDate }
      : null;
  const priorSalesThreshold =
    previous?.basis?.exceedsLimit || exceedsSpecificLimit(previous?.specific);
  if (filing && !priorSalesThreshold) {
    items.push({
      ruleKey: `consumption-tax.${filing.key}-notice`,
      kind: "filing",
      title: `消費税課税事業者届出書（${filing.label}）（税務署）`,
      dueDate: addMonths(filing.end, 2),
      note: `第 ${yearNo} 期から課税の見込み（概算）· 速やかに提出`,
    });
  }
  if (
    previous?.taxable !== null &&
    !previous?.taxable &&
    previousMethod !== "simplified" &&
    (assessment.basis?.annualized ?? 0n) <= SIMPLIFIED_TAX_SALES_LIMIT
  ) {
    items.push({
      ruleKey: "consumption-tax.simplified-election",
      kind: "filing",
      title: "簡易課税制度選択届出書（税務署）",
      dueDate: previousEnd,
      note: `第 ${yearNo} 期から簡易課税にする場合`,
    });
  }
  return items;
}

export interface SyncCalendarItemsResult {
  created: number;
  updated: number;
  /** Open items whose rule no longer gives one, deleted. */
  removed: number;
}

function itemKey(fiscalYearId: string | null, ruleKey: string | null): string {
  return `${fiscalYearId ?? ""}\u0000${ruleKey ?? ""}`;
}

function differs(row: CalendarItem, item: BuiltCalendarItem): boolean {
  return (
    row.kind !== item.kind ||
    row.title !== item.title ||
    row.note !== item.note ||
    fromDbDate(row.dueDate) !== item.dueDate
  );
}

function completionDiffers(row: CalendarItem, item: BuiltCalendarItem): boolean {
  if (item.completedOn === undefined) return false;
  const current = row.completedAt ? fromDbDate(row.completedAt) : null;
  return current !== item.completedOn;
}

/**
 * The initial social-insurance application is one company-wide deadline. Keep it independent of
 * fiscal-year creation so a future qualification date remains visible, and never create a second
 * open application when the earliest qualification date moves to another period.
 */
async function syncSocialInsuranceApplication(
  tx: Tx,
  company: CalendarRuleInput["company"],
  actor: string,
  includeFounding: boolean,
): Promise<SyncCalendarItemsResult> {
  const dueDate = addDays(company.firstSocialInsuredOn ?? company.foundedOn, 5);
  const rows = await tx.calendarItem.findMany({
    where: { ruleKey: SOCIAL_INSURANCE_APPLICATION_KEY },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const completed = rows.filter((row) => row.completedAt !== null);
  const open = rows.filter((row) => row.completedAt === null);
  let removed = 0;

  // Once filed (or marked not applicable), keep the completed record and remove open duplicates.
  if (completed.length > 0 || (!includeFounding && !company.firstSocialInsuredOn)) {
    for (const row of open) {
      await tx.calendarItem.delete({ where: { id: row.id } });
      await appendAuditLog(tx, {
        actor,
        action: "calendar_item.delete",
        entity: "calendar_item",
        entityId: row.id,
        before: row,
      });
      removed += 1;
    }
    return { created: 0, updated: 0, removed };
  }

  const [canonical, ...duplicates] = open;
  for (const row of duplicates) {
    await tx.calendarItem.delete({ where: { id: row.id } });
    await appendAuditLog(tx, {
      actor,
      action: "calendar_item.delete",
      entity: "calendar_item",
      entityId: row.id,
      before: row,
    });
    removed += 1;
  }

  if (!canonical) {
    const created = await tx.calendarItem.create({
      data: {
        id: newId(),
        fiscalYearId: null,
        ruleKey: SOCIAL_INSURANCE_APPLICATION_KEY,
        kind: "filing",
        title: SOCIAL_INSURANCE_APPLICATION_TITLE,
        dueDate: toDbDate(dueDate),
        note: SOCIAL_INSURANCE_APPLICATION_NOTE,
      },
    });
    await appendAuditLog(tx, {
      actor,
      action: "calendar_item.create",
      entity: "calendar_item",
      entityId: created.id,
      after: created,
    });
    return { created: 1, updated: 0, removed };
  }

  const dueDateChanged = fromDbDate(canonical.dueDate) !== dueDate;
  const changed =
    canonical.fiscalYearId !== null ||
    dueDateChanged ||
    canonical.kind !== "filing" ||
    canonical.title !== SOCIAL_INSURANCE_APPLICATION_TITLE ||
    canonical.note !== SOCIAL_INSURANCE_APPLICATION_NOTE;
  if (!changed) return { created: 0, updated: 0, removed };

  const updated = await tx.calendarItem.update({
    where: { id: canonical.id },
    data: {
      fiscalYearId: null,
      kind: "filing",
      title: SOCIAL_INSURANCE_APPLICATION_TITLE,
      dueDate: toDbDate(dueDate),
      note: SOCIAL_INSURANCE_APPLICATION_NOTE,
      ...(dueDateChanged ? { lastNotifiedOn: null } : {}),
    },
  });
  await appendAuditLog(tx, {
    actor,
    action: "calendar_item.update",
    entity: "calendar_item",
    entityId: canonical.id,
    before: canonical,
    after: updated,
  });
  return { created: 0, updated: 1, removed };
}

/**
 * Brings the calendar in line with the rules for every fiscal year (idempotent, one transaction):
 * missing items are created; open items follow the rule's date, title, note and kind, and are
 * deleted once their rule gives none (a generated reminder, not a book: the audit log keeps the
 * row). Completed items are left as they are, except approval and announcement items whose saved
 * dates in 決算書の設定 are authoritative. Payroll rows remain as they are; the social-insurance
 * application is synchronized once for the company because its date can precede a not-yet-created
 * fiscal year.
 */
export async function syncCalendarItems(
  db: Db,
  options: WriteOptions,
): Promise<SyncCalendarItemsResult> {
  return runInTransaction(db, async (tx) => {
    // The same lock as fiscal year creation: the years read here stay put, and two runs queue.
    await lockSettings(tx, "fiscalYears");
    const company = await getCompany(tx);
    if (!company) return { created: 0, updated: 0, removed: 0 };
    const firstSocialInsured = await tx.employee.findFirst({
      where: { socialInsured: true, insuredFrom: { not: null } },
      select: { insuredFrom: true },
      orderBy: { insuredFrom: "asc" },
    });
    const calendarCompany = {
      ...company,
      firstSocialInsuredOn: fromDbDateOrNull(firstSocialInsured?.insuredFrom ?? null),
    };
    const fiscalYears = await listFiscalYears(tx);
    const first = firstFiscalYear(fiscalYears);
    const startsAtFounding = !first || isFoundingYear(first, company.foundedOn);
    // A company that moved here in the middle of its life: what was due before the day it registered
    // was filed elsewhere, and is not reported as overdue.
    const { createdAt } = await requireCompanyRow(tx);
    const movedOn = startsAtFounding ? null : todayInJapan(createdAt);
    const statementSettings = await tx.fiscalYear.findMany({
      where: { id: { in: fiscalYears.map((year) => year.id) } },
      select: { id: true, statementSettings: true },
    });
    const statementDates = new Map(
      statementSettings.map((year) => [
        year.id,
        year.statementSettings === null
          ? normalizeStatementSettings(null)
          : normalizeStatementSettings(year.statementSettings),
      ]),
    );
    const proposal = await proposeNextFiscalYear(tx);
    const { years: assessments, proposed } = await loadConsumptionTaxAssessments(
      tx,
      fiscalYears,
      company,
      proposal,
    );
    // Keep the same reminder and its completion history when the proposed year is created.
    for (const year of fiscalYears) {
      const previous = fiscalYears.find((item) => item.no === year.no - 1);
      if (!previous) continue;
      const prefix = `consumption-tax.proposed.${year.no}.`;
      const pending = await tx.calendarItem.findMany({
        where: { fiscalYearId: previous.id, ruleKey: { startsWith: prefix } },
      });
      for (const row of pending) {
        const ruleKey = `consumption-tax.${row.ruleKey!.slice(prefix.length)}`;
        const existing = await tx.calendarItem.findFirst({
          where: { fiscalYearId: year.id, ruleKey },
          select: { id: true },
        });
        if (existing) continue;
        const updated = await tx.calendarItem.update({
          where: { id: row.id },
          data: { fiscalYearId: year.id, ruleKey },
        });
        await appendAuditLog(tx, {
          actor: options.actor,
          action: "calendar_item.update",
          entity: "calendar_item",
          entityId: row.id,
          before: row,
          after: updated,
        });
      }
    }
    const existing = new Map(
      (
        await tx.calendarItem.findMany({
          where: {
            fiscalYearId: { in: fiscalYears.map((year) => year.id) },
            ruleKey: { not: null },
          },
        })
      ).map((row) => [itemKey(row.fiscalYearId, row.ruleKey), row]),
    );

    let created = 0;
    let updated = 0;
    const given = new Set<string>();
    for (const fiscalYear of fiscalYears) {
      const settings = statementDates.get(fiscalYear.id);
      const items = buildCalendarItems({
        company: calendarCompany,
        fiscalYear: {
          ...fiscalYear,
          ...(settings
            ? {
                shareholdersMeetingOn: settings.shareholdersMeetingOn,
                announcementPublishedOn: settings.announcementPublishedOn,
              }
            : {}),
        },
      });
      const previous = fiscalYears.find((year) => year.no === fiscalYear.no - 1);
      if (previous)
        items.push(
          ...consumptionTaxFilings(
            assessments[fiscalYear.id],
            assessments[previous.id],
            fiscalYear.no,
            previous.endDate,
            previous.consumptionTax,
          ),
        );
      if (proposal && fiscalYear.id === fiscalYears.at(-1)?.id) {
        items.push(
          ...consumptionTaxFilings(
            proposed ?? undefined,
            assessments[fiscalYear.id],
            fiscalYear.no + 1,
            fiscalYear.endDate,
            fiscalYear.consumptionTax,
          ).map((item) => ({
            ...item,
            ruleKey: `consumption-tax.proposed.${fiscalYear.no + 1}.${item.ruleKey.slice("consumption-tax.".length)}`,
          })),
        );
      }
      for (const item of items) {
        if (item.ruleKey === SOCIAL_INSURANCE_APPLICATION_KEY) continue;
        if (movedOn !== null && item.dueDate < movedOn) continue;
        given.add(itemKey(fiscalYear.id, item.ruleKey));
        const row = existing.get(itemKey(fiscalYear.id, item.ruleKey));
        if (!row) {
          const inserted = await tx.calendarItem.create({
            data: {
              id: newId(),
              fiscalYearId: fiscalYear.id,
              ruleKey: item.ruleKey,
              kind: item.kind,
              title: item.title,
              dueDate: toDbDate(item.dueDate),
              note: item.note,
              ...(item.completedOn !== undefined
                ? {
                    completedAt: item.completedOn ? toDbDate(item.completedOn) : null,
                    completedBy: item.completedOn ? options.actor : null,
                  }
                : {}),
            },
          });
          await appendAuditLog(tx, {
            actor: options.actor,
            action: "calendar_item.create",
            entity: "calendar_item",
            entityId: inserted.id,
            after: inserted,
          });
          created += 1;
          continue;
        }
        const completionChanged = completionDiffers(row, item);
        if (
          (row.completedAt !== null && item.completedOn === undefined) ||
          (!differs(row, item) && !completionChanged)
        )
          continue;
        const after = await tx.calendarItem.update({
          where: { id: row.id },
          data: {
            kind: item.kind,
            title: item.title,
            dueDate: toDbDate(item.dueDate),
            note: item.note,
            ...(item.completedOn !== undefined
              ? {
                  completedAt: item.completedOn ? toDbDate(item.completedOn) : null,
                  completedBy: item.completedOn ? options.actor : null,
                }
              : {}),
          },
        });
        await appendAuditLog(tx, {
          actor: options.actor,
          action: completionChanged
            ? item.completedOn === null
              ? "calendar_item.reopen"
              : row.completedAt === null
                ? "calendar_item.complete"
                : "calendar_item.update"
            : "calendar_item.update",
          entity: "calendar_item",
          entityId: row.id,
          before: row,
          after,
        });
        updated += 1;
      }
    }

    // A rule taken out (or no longer giving an item in that year): its open items would go on
    // being mailed. Completed ones stay as the record of what was done.
    let removed = 0;
    for (const [key, row] of existing) {
      const announcementWithoutApproval = row.ruleKey === FINANCIAL_STATEMENT_ANNOUNCEMENT_KEY;
      if (row.ruleKey === SOCIAL_INSURANCE_APPLICATION_KEY) continue;
      if (given.has(key) || (row.completedAt !== null && !announcementWithoutApproval)) continue;
      await tx.calendarItem.delete({ where: { id: row.id } });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "calendar_item.delete",
        entity: "calendar_item",
        entityId: row.id,
        before: row,
      });
      removed += 1;
    }
    const socialInsurance = await syncSocialInsuranceApplication(
      tx,
      calendarCompany,
      options.actor,
      startsAtFounding,
    );
    await syncInitialLaborFilings(tx, options.actor);
    return {
      created: created + socialInsurance.created,
      updated: updated + socialInsurance.updated,
      removed: removed + socialInsurance.removed,
    };
  });
}

/** A calendar item as the reminder selection sees it. */
export interface CalendarNoticeItem {
  id: string;
  ruleKey?: string | null;
  dueDate: CalendarDate;
  completedAt: Date | null;
  lastNotifiedOn: CalendarDate | null;
  title: string;
  note: string | null;
  kind: CalendarItemKind;
}

export type CalendarNoticeStage = "preparation" | "week" | "today" | "overdue";

export interface CalendarNotice {
  stage: CalendarNoticeStage;
  item: CalendarNoticeItem;
}

function noticeStage(item: CalendarNoticeItem, today: CalendarDate): CalendarNoticeStage | null {
  const preparation = FILING_PREPARATION.some(({ key }) => key === item.ruleKey);
  const weekBefore = addDays(item.dueDate, preparation ? -30 : -7);
  const notifiedSince = (day: CalendarDate) =>
    item.lastNotifiedOn !== null && item.lastNotifiedOn >= day;
  if (today < weekBefore) return null;
  if (today < item.dueDate)
    return notifiedSince(weekBefore) ? null : preparation ? "preparation" : "week";
  if (notifiedSince(item.dueDate)) return null;
  return today === item.dueDate ? "today" : "overdue";
}

/**
 * The reminders due on `today` (pure): an open item is mailed once when it comes within 7 days,
 * and once more on its due date, or as overdue when the due-date mail never went out.
 * Sorted by due date (items with the same date keep their order).
 */
export function selectCalendarNotices(
  items: readonly CalendarNoticeItem[],
  today: CalendarDate,
): CalendarNotice[] {
  const notices: CalendarNotice[] = [];
  for (const item of items) {
    if (item.completedAt !== null) continue;
    const stage = noticeStage(item, today);
    if (stage) notices.push({ stage, item });
  }
  return notices.sort((a, b) => compareDates(a.item.dueDate, b.item.dueDate));
}

const feeCalendarVisible = {
  OR: [
    { ruleKey: null },
    { ruleKey: { not: { startsWith: FEE_WITHHOLDING_CALENDAR_PREFIX } } },
    { feeWithholdingPayments: { some: { entry: { status: "posted" } } } },
  ],
} satisfies Prisma.CalendarItemWhereInput;

/** The deadlines in use: 源泉 with a payment behind it, and 算定基礎届 while 給与 is on. */
export async function calendarVisible(db: Db): Promise<Prisma.CalendarItemWhereInput> {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { payrollEnabled: true },
  });
  return company?.payrollEnabled === false
    ? {
        AND: [
          feeCalendarVisible,
          { OR: [{ ruleKey: null }, { ruleKey: { not: ASSESSMENT_KEY } }] },
        ],
      }
    : feeCalendarVisible;
}

const feePaymentNotes = {
  feeWithholdingPayments: { where: { entry: { status: "posted" } }, select: { amount: true } },
} satisfies Prisma.CalendarItemInclude;

function feeNote(row: CalendarItem & { feeWithholdingPayments: { amount: bigint }[] }) {
  const payments = row.feeWithholdingPayments;
  return payments.length
    ? `${payments.length} 件 · 源泉所得税 ${formatYen(payments.reduce((total, payment) => total + payment.amount, 0n))} 円`
    : row.note;
}

function toNoticeItem(
  row: CalendarItem & { feeWithholdingPayments: { amount: bigint }[] },
): CalendarNoticeItem {
  return {
    id: row.id,
    dueDate: fromDbDate(row.dueDate),
    completedAt: row.completedAt,
    lastNotifiedOn: fromDbDateOrNull(row.lastNotifiedOn),
    ruleKey: row.ruleKey,
    title: row.title,
    note: feeNote(row),
    kind: row.kind,
  };
}

/** Open (not completed) items, by due date. */
export async function loadOpenCalendarItems(db: Db): Promise<CalendarNoticeItem[]> {
  const rows = await db.calendarItem.findMany({
    where: { AND: [{ completedAt: null }, await calendarVisible(db)] },
    include: feePaymentNotes,
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
  });
  return rows.map(toNoticeItem);
}

/** Records that the reminder mail for these items went out `today` (one audit entry). */
export async function markCalendarItemsNotified(
  db: Db,
  ids: readonly string[],
  today: CalendarDate,
  options: WriteOptions,
): Promise<void> {
  if (ids.length === 0) return;
  await runInTransaction(db, async (tx) => {
    await tx.calendarItem.updateMany({
      where: { id: { in: [...ids] } },
      data: { lastNotifiedOn: toDbDate(today) },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "calendar_item.notify",
      entity: "calendar_item",
      entityId: null,
      after: { ids, today },
    });
  });
}

// ---------------------------------------------------------------------------
// The calendar screen (24): the list, 完了にする / 未完了に戻す
// ---------------------------------------------------------------------------

const ANNUAL_RETURN_KEY = "annual.tax-return";
const INTERIM_RETURN_KEY = "annual.interim-return";
export const FILING_PREPARATION_KEYS = FILING_PREPARATION.map(({ key }) => key);

export function filingCalendarSection(ruleKey: string | null): "annual" | "interim" | undefined {
  if (ruleKey === INTERIM_RETURN_KEY) return "interim";
  if (
    ruleKey === ANNUAL_RETURN_KEY ||
    ruleKey === FILING_DEADLINE_KEY ||
    FILING_PREPARATION.some(({ key }) => key === ruleKey)
  )
    return "annual";
  return undefined;
}

export const DEADLINE_WINDOW_DAYS = 7;

/** A deadline as the calendar screen shows it. */
export interface CalendarListItem {
  id: string;
  kind: CalendarItemKind;
  title: string;
  note: string | null;
  dueDate: CalendarDate;
  completedAt: Date | null;
  completedBy: string | null;
  /**
   * Where the completion is recorded: on the calendar screen, or on the payroll screen for the
   * payments a pay run added (22 §7: 納付を登録 posts the entry and completes the item).
   */
  managedBy: "calendar" | "payroll_summary" | "payroll" | "company" | "labor_notice" | "statements";
  statementTask?: "approval" | "announcement";
  statementHref?: string;
  filing?: "interim" | "annual";
  laborNoticeHref?: string;
  laborRenewalHref?: string;
  withholdingPeriod?: string;
}

/** The deadlines of one fiscal year (`fiscalYear` is `null` for items outside every year). */
export interface CalendarGroup {
  fiscalYear: { id: string; no: number; startDate: CalendarDate; endDate: CalendarDate } | null;
  /** Not completed, by due date (then title). */
  open: CalendarListItem[];
  /** Completed, by due date (then title). */
  completed: CalendarListItem[];
}

/** The employee's current notice is where a fixed-term renewal is recorded. */
export function laborNoticeCalendarHref(ruleKey: string | null): string | null {
  const employeeId = ruleKey?.match(
    /^payroll\.contract\.([A-Za-z0-9_-]+)\.\d{4}-\d{2}-\d{2}$/,
  )?.[1];
  return employeeId ? `/payroll/employees/${encodeURIComponent(employeeId)}/terms` : null;
}

function toListItem(row: CalendarItem): CalendarListItem {
  const laborNoticeHref = laborNoticeCalendarHref(row.ruleKey);
  const renewal = laborRenewalHref(row.ruleKey);
  const withholdingPeriod = withholdingSlipValueFromRuleKey(row.ruleKey);
  const filing = filingCalendarSection(row.ruleKey);
  const statementTask =
    row.ruleKey === STATEMENTS_APPROVAL_KEY
      ? "approval"
      : row.ruleKey === FINANCIAL_STATEMENT_ANNOUNCEMENT_KEY
        ? "announcement"
        : undefined;
  return {
    ...(withholdingPeriod ? { withholdingPeriod } : {}),
    id: row.id,
    kind: row.kind,
    title: row.title,
    note: row.note,
    dueDate: fromDbDate(row.dueDate),
    completedAt: row.completedAt,
    completedBy: row.completedBy,
    managedBy: statementTask
      ? "statements"
      : row.ruleKey === ELECTRONIC_BOOKS_NOTICE_KEY
        ? "company"
        : laborNoticeHref
          ? "labor_notice"
          : isPayrollCalendarItem(row)
            ? "payroll"
            : "calendar",
    ...(renewal ? { laborRenewalHref: renewal } : {}),
    ...(laborNoticeHref ? { laborNoticeHref } : {}),
    ...(statementTask ? { statementTask } : {}),
    ...(filing ? { filing } : {}),
  };
}

/**
 * The calendar screen's list (24 §3): one group per fiscal year from 第 1 期, years without items
 * included. An item of no fiscal year (the payroll payments) goes to the year its due date falls
 * in; the ones outside every year come last, in a group of their own.
 */
export function visibleDeadline(
  row: Pick<CalendarItem, "ruleKey" | "fiscalYearId">,
  payrollDetail?: boolean,
) {
  return (
    payrollDetail ||
    isPayrollCalendarItem(row) ||
    (!row.ruleKey?.startsWith("payroll.") &&
      !row.ruleKey?.startsWith(LABOR_INSURANCE_FILING_PREFIX))
  );
}

export async function listCalendarItems(
  db: Db,
  options: { payrollDetail?: boolean } = {},
): Promise<CalendarGroup[]> {
  const fiscalYears = (
    await db.fiscalYear.findMany({
      orderBy: { no: "asc" },
      select: { id: true, no: true, startDate: true, endDate: true },
    })
  ).map((year) => ({
    id: year.id,
    no: year.no,
    startDate: fromDbDate(year.startDate),
    endDate: fromDbDate(year.endDate),
  }));
  const rows = await db.calendarItem.findMany({
    where: { OR: [{ completedAt: { not: null } }, await calendarVisible(db)] },
    include: feePaymentNotes,
    orderBy: [{ dueDate: "asc" }, { title: "asc" }, { id: "asc" }],
  });
  const yearById = new Map(fiscalYears.map((year) => [year.id, year]));
  const company = await getCompany(db);
  const groups = new Map<string | null, CalendarGroup>(
    fiscalYears.map((year) => [year.id, { fiscalYear: year, open: [], completed: [] }]),
  );
  const presentNotices = new Set<string | null>();
  const renewals = await showLaborRenewals(db, rows);
  for (const row of rows) {
    if (
      !visibleDeadline(row, options.payrollDetail) ||
      (laborRenewalHref(row.ruleKey) && (!renewals || row.completedBy === "labor-renewal"))
    )
      continue;
    if (row.ruleKey === ELECTRONIC_BOOKS_NOTICE_KEY) {
      if (!company || company.electronicBooksNoticeFiledOn || company.electronicBooksNoticeOptedOut)
        continue;
      presentNotices.add(row.fiscalYearId);
    }
    const owningYear = row.fiscalYearId ? yearById.get(row.fiscalYearId) : undefined;
    const item = toListItem({ ...row, note: feeNote(row) });
    if (!options.payrollDetail && item.managedBy === "payroll") item.managedBy = "payroll_summary";
    if (!options.payrollDetail) delete item.withholdingPeriod;
    if (item.statementTask && owningYear) {
      item.statementHref = `/closing/statements?fy=${owningYear.no}#settings`;
    }
    const yearId =
      row.fiscalYearId ??
      fiscalYears.find((year) => year.startDate <= item.dueDate && item.dueDate <= year.endDate)
        ?.id;
    let group = (yearId === undefined ? undefined : groups.get(yearId)) ?? groups.get(null);
    if (!group) {
      group = { fiscalYear: null, open: [], completed: [] };
      groups.set(null, group);
    }
    (item.completedAt === null ? group.open : group.completed).push(item);
  }
  if (company && !company.electronicBooksNoticeFiledOn && !company.electronicBooksNoticeOptedOut) {
    for (const year of fiscalYears) {
      if (presentNotices.has(year.id)) continue;
      const group = groups.get(year.id)!;
      group.open.push({
        id: `electronic-books-notice-${year.id}`,
        kind: "filing",
        title: ELECTRONIC_BOOKS_NOTICE_TITLE,
        note: null,
        dueDate: corporateTaxDueDate(year.endDate),
        completedAt: null,
        completedBy: null,
        managedBy: "company",
      });
      group.open.sort(
        (a, b) => compareDates(a.dueDate, b.dueDate) || a.title.localeCompare(b.title, "ja"),
      );
    }
  }
  for (const group of groups.values()) {
    group.open.sort(compareCalendarItems);
    group.completed.sort(compareCalendarItems);
  }
  return [...groups.values()];
}

/** How the calendar screen shows an item on a day (24 §1). */
export type CalendarItemStatus =
  | { kind: "completed"; on: CalendarDate }
  | { kind: "overdue" }
  | { kind: "today" }
  | { kind: "soon"; days: number }
  | { kind: "open" };

/**
 * The state of an item on `today` (pure): completed (on the JST day it was recorded), overdue, due
 * today, due within the home's 7 days (`soon`), or later (`open`).
 */
export function calendarItemStatus(
  item: { dueDate: CalendarDate; completedAt: Date | null },
  today: CalendarDate,
): CalendarItemStatus {
  if (item.completedAt !== null) return { kind: "completed", on: todayInJapan(item.completedAt) };
  if (item.dueDate < today) return { kind: "overdue" };
  if (item.dueDate === today) return { kind: "today" };
  const days = daysBetween(today, item.dueDate);
  return days <= DEADLINE_WINDOW_DAYS ? { kind: "soon", days } : { kind: "open" };
}

const CALENDAR_ITEM_NOT_FOUND = "この期限は見つかりません。画面を読み込み直してください";

async function setCalendarItemCompleted(
  db: Db,
  id: string,
  completed: boolean,
  options: WriteOptions,
  fromFiling = false,
): Promise<CalendarListItem> {
  return runInTransaction(db, async (tx) => {
    // The sync's lock: a sync that read the item as open cannot overwrite it once completed.
    await lockSettings(tx, "fiscalYears");
    const row = await tx.calendarItem.findUnique({ where: { id } });
    if (!row) throw new SettingsError(CALENDAR_ITEM_NOT_FOUND);
    // A payroll payment is completed by registering it on the payroll screen, which posts the
    // entry (22 §7): completing or reopening it here would put the schedule and the ledger apart.
    if (row.ruleKey === ELECTRONIC_BOOKS_NOTICE_KEY)
      throw new SettingsError("提出日は 設定 › 事業所 から記録してください");
    if (
      row.ruleKey === STATEMENTS_APPROVAL_KEY ||
      row.ruleKey === FINANCIAL_STATEMENT_ANNOUNCEMENT_KEY
    )
      throw new SettingsError("日付は 決算 › 決算書の設定 から記録してください");
    if (row.ruleKey?.startsWith(RENEWAL_PREFIX))
      throw new SettingsError("年度更新の画面で納付を登録してください");
    if (laborNoticeCalendarHref(row.ruleKey))
      throw new SettingsError("契約の更新は対象の労働条件通知書から記録してください");
    if (isPayrollCalendarItem(row)) {
      throw new SettingsError(`「${row.title}」は給与の画面で納付を記録します`);
    }
    if (filingCalendarSection(row.ruleKey) && !fromFiling) {
      throw new SettingsError("月次・決算 › 決算 の申告手順から記録してください");
    }
    if (!completed && row.ruleKey?.startsWith(LABOR_INSURANCE_FILING_PREFIX)) {
      await lockSettings(tx, "initialLaborInsurance");
      const settings = await getLaborInsuranceSettings(tx);
      if (
        settings?.laborInsuranceNumber ||
        (settings?.employmentOfficeNumber &&
          row.ruleKey === LABOR_INSURANCE_FILING_PREFIX + "employment")
      ) {
        throw new SettingsError("保険番号を記録した届出は未完了に戻せません");
      }
    }
    // Already so (another tab, a second click): nothing to write, nothing to log.
    if ((row.completedAt !== null) === completed) return toListItem(row);
    const after = await tx.calendarItem.update({
      where: { id },
      data: completed
        ? { completedAt: new Date(), completedBy: options.actor }
        : { completedAt: null, completedBy: null },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: completed ? "calendar_item.complete" : "calendar_item.reopen",
      entity: "calendar_item",
      entityId: id,
      before: row,
      after,
    });
    return toListItem(after);
  });
}

/**
 * 完了にする (24 §2): records when and by whom (audit `calendar_item.complete`). The sync and the
 * reminders leave a completed item alone.
 */
export async function completeCalendarItem(
  db: Db,
  id: string,
  options: WriteOptions,
): Promise<CalendarListItem> {
  return setCalendarItemCompleted(db, id, true, options);
}

/**
 * 未完了に戻す (24 §2): clears the record (audit `calendar_item.reopen`). The next sync puts the item
 * back on its rule; reminders already sent are not sent again (`lastNotifiedOn` stays).
 */
export async function reopenCalendarItem(
  db: Db,
  id: string,
  options: WriteOptions,
): Promise<CalendarListItem> {
  return setCalendarItemCompleted(db, id, false, options);
}

/** Records the filing deadline through the workflow after a receipt has been checked. */
export async function markFilingDeadline(
  db: Db,
  id: string,
  completed: boolean,
  options: WriteOptions,
) {
  return setCalendarItemCompleted(db, id, completed, options, true);
}
