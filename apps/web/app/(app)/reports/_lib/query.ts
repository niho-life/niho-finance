import { payrollVisibility } from "@/lib/authz";
import { loadReportSource, todayInJapan } from "@niho-finance/db";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import {
  isBreakdownAxis,
  isBreakdownSide,
  isBreakdownSort,
  isBreakdownTop,
  isJournalStatusFilter,
  isPeriodPreset,
  NONE_KEY,
  SUBSIDIARY_AXES,
  type SubsidiaryAxis,
  periodSearchParams,
  resolveReportPeriod,
  type AdjustmentFilter,
  type StatementComparison,
  type BreakdownAxis,
  type BreakdownSide,
  type BreakdownSort,
  type BreakdownTop,
  type JournalStatusFilter,
  type JournalFilters,
  type ReportPeriod,
  type ReportQuery,
  type ReportSource,
  type SegmentAllocationMode,
} from "@niho-finance/reports";
import { cache } from "react";
import { db } from "@/lib/data";
import { journalFilters } from "./journal-query";
import type { ExportFormat, ReportTab } from "./tabs";

/** What `searchParams` of a page (or `URLSearchParams` of a route) gives. */
export type RawSearchParams = Record<string, string | string[] | undefined>;

/** 集計's conditions (14-reports §15). */
export interface BreakdownParams {
  axis: BreakdownAxis;
  side: BreakdownSide;
  top: BreakdownTop;
  sort: BreakdownSort;
}

export const BREAKDOWN_DEFAULTS: BreakdownParams = {
  axis: "partner",
  side: "revenue",
  top: "10",
  sort: "amount",
};

/** The URL of a report, parsed (14-reports §1). Unknown or malformed values are dropped. */
export interface ReportParams {
  query: ReportQuery;
  /** 仕訳帳: the page (1-based). */
  page: number;
  /** 仕訳帳: すべて / 登録済みだけ. */
  status: JournalStatusFilter;
  journal: JournalFilters;
  ledgerView: "general" | "cash" | "aux";
  wallet: string | null;
  subsidiaryAxis: SubsidiaryAxis;
  exactTagIds: readonly string[] | null;
  segmentMissing: boolean;
  /** 総勘定元帳: the account and, optionally, one of its sub-accounts. */
  account: string | null;
  sub: string | null;
  /** 集計 and 総勘定元帳 (§15.3): an existing partner id or `none` (取引先なし). */
  partner: string | null;
  /** 集計 and 総勘定元帳: an existing tag id or `none` (タグなし). */
  tag: string | null;
  breakdown: BreakdownParams;
  /** 月次推移: statement and prior-year display. */
  monthlyCashflow: boolean;
  cashPlan: boolean;
  prospects: boolean;
  budget: boolean;
  budgetMonthly: boolean;
  segmentAllocation: SegmentAllocationMode;
  cashPlanMode: "cash" | "profit";
  statementDisplay: "total" | "monthly";
  monthlyStatement: "income-statement" | "balance-sheet";
  monthlyComparison: "none" | "difference" | "rate";
  statementComparison: StatementComparison;
  adjustments: AdjustmentFilter | null;
  statementUnit: "yen" | "thousand";
}

function first(value: string | string[] | undefined | null): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value ?? undefined;
}

export function searchParamsRecord(params: URLSearchParams): RawSearchParams {
  const record: RawSearchParams = {};
  for (const key of new Set(params.keys())) record[key] = params.getAll(key);
  return record;
}

function positiveInteger(value: string | undefined): number | null {
  if (!value || !/^\d{1,6}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}

function calendarDate(value: string | undefined): CalendarDate | null {
  return isCalendarDate(value) ? value : null;
}

export function parseReportParams(raw: RawSearchParams, source: ReportSource): ReportParams {
  const period = first(raw.period);
  const segment = first(raw.segment);
  const status = first(raw.status);
  const account = first(raw.account);
  const sub = first(raw.sub);
  const accountId =
    account && source.accounts.some((candidate) => candidate.id === account) ? account : null;
  const subAccountId =
    accountId &&
    sub &&
    source.subAccounts.some(
      (candidate) => candidate.id === sub && candidate.accountId === accountId,
    )
      ? sub
      : null;
  const partner = first(raw.partner);
  const tag = first(raw.tag);
  const axis = first(raw.axis);
  const side = first(raw.side);
  const top = first(raw.top);
  const sort = first(raw.sort);
  const view = first(raw.view);
  const tags = first(raw.tagSet);
  const tagIds = tags === NONE_KEY ? [] : [...new Set(tags?.split(",") ?? [])];
  const comparison = first(raw.compare);
  const allocation = first(raw.allocation);
  const adjustments = first(raw.adjustments);
  return {
    query: {
      fy: positiveInteger(first(raw.fy)),
      period: isPeriodPreset(period) ? period : null,
      from: calendarDate(first(raw.from)),
      to: calendarDate(first(raw.to)),
      segment:
        segment && source.segments.some((candidate) => candidate.id === segment) ? segment : null,
    },
    page: positiveInteger(first(raw.page)) ?? 1,
    status: isJournalStatusFilter(status) ? status : "all",
    ledgerView: view === "cash" || view === "aux" ? view : "general",
    wallet: source.wallets.find(({ id }) => id === first(raw.wallet))?.id ?? null,
    subsidiaryAxis: SUBSIDIARY_AXES.find((axis) => axis === first(raw.axis)) ?? "partner",
    exactTagIds:
      !tag && tags && tagIds.every((id) => source.memoTags.some((tag) => tag.id === id))
        ? tagIds
        : null,
    segmentMissing: !segment && first(raw.segmentMissing) === "1",
    journal: journalFilters(raw, source, accountId),
    account: accountId,
    sub: subAccountId,
    partner:
      partner === NONE_KEY || source.partners.some((candidate) => candidate.id === partner)
        ? (partner ?? null)
        : null,
    tag:
      tag === NONE_KEY || source.memoTags.some((candidate) => candidate.id === tag)
        ? (tag ?? null)
        : null,
    breakdown: {
      axis: isBreakdownAxis(axis) ? axis : BREAKDOWN_DEFAULTS.axis,
      side: isBreakdownSide(side) ? side : BREAKDOWN_DEFAULTS.side,
      top: isBreakdownTop(top) ? top : BREAKDOWN_DEFAULTS.top,
      sort: isBreakdownSort(sort) ? sort : BREAKDOWN_DEFAULTS.sort,
    },
    monthlyCashflow: first(raw.view) === "actual",
    cashPlan: first(raw.view) === "plan",
    prospects: first(raw.prospects) === "1",
    budget: first(raw.view) === "budget",
    budgetMonthly: first(raw.mode) === "monthly",
    segmentAllocation: allocation === "sales" || allocation === "fixed" ? allocation : "none",
    cashPlanMode: first(raw.mode) === "profit" ? "profit" : "cash",
    statementDisplay: first(raw.display) === "monthly" ? "monthly" : "total",
    monthlyStatement:
      first(raw.statement) === "balance-sheet" ? "balance-sheet" : "income-statement",
    monthlyComparison:
      comparison === "rate" || (comparison === "prior" && first(raw.detail) === "rate")
        ? "rate"
        : comparison === "difference" || comparison === "prior"
          ? "difference"
          : "none",
    statementComparison:
      comparison === "prior" || comparison === "previous-end" ? comparison : "none",
    adjustments:
      adjustments === "include" || adjustments === "exclude" || adjustments === "only"
        ? adjustments
        : null,
    statementUnit: first(raw.unit) === "thousand" ? "thousand" : "yen",
  };
}

/**
 * 集計's parameters for a link: the defaults are left out (shorter URLs), the filters kept.
 * `overrides` replaces some (a drill-down, the 収益 / 費用 switch).
 */
export function breakdownLinkParams(
  params: Pick<ReportParams, "breakdown" | "partner" | "tag">,
  overrides: Partial<BreakdownParams> & { partner?: string | null; tag?: string | null } = {},
): ExtraParams {
  const merged = { ...params.breakdown, ...overrides };
  const keyed = (key: keyof BreakdownParams) =>
    merged[key] === BREAKDOWN_DEFAULTS[key] ? null : merged[key];
  return {
    axis: keyed("axis"),
    side: keyed("side"),
    top: keyed("top"),
    sort: keyed("sort"),
    partner: overrides.partner !== undefined ? overrides.partner : params.partner,
    tag: overrides.tag !== undefined ? overrides.tag : params.tag,
  };
}

export function ledgerSplitLabels(source: ReportSource, params: ReportParams) {
  const labels: { name: string; label: string; value: "tagSet" | "segmentMissing" }[] = [];
  if (params.exactTagIds) {
    const ids = params.exactTagIds;
    const names = source.memoTags.filter(({ id }) => ids.includes(id)).map(({ name }) => name);
    labels.push({
      name: "タグの内訳",
      label: names.length ? names.join("・") : "タグなし",
      value: "tagSet",
    });
  }
  if (params.segmentMissing)
    labels.push({ name: "セグメント", label: "セグメントなし", value: "segmentMissing" });
  return labels;
}

/** The book and today, read once per request (the frame and the page share it). */
export const loadReports = cache(async (evidence = false, evidenceCandidates = false) => {
  const prisma = await db();
  const source = await loadReportSource(prisma, {
    ...(await payrollVisibility()),
    evidence,
    evidenceCandidates,
  });
  return { prisma, source, today: todayInJapan() };
});

/** `null` without a fiscal year (the setup creates the first one, so only in odd states). */
export function resolvePeriodOrNull(
  source: ReportSource,
  query: ReportQuery,
  today: CalendarDate,
): ReportPeriod | null {
  return resolveReportPeriod(query, source.fiscalYears, today);
}

export type ExtraParams = Readonly<Record<string, string | number | null | undefined>>;

function withParams(base: Record<string, string>, extra: ExtraParams): string {
  const params = new URLSearchParams(base);
  for (const [key, value] of Object.entries(extra)) {
    if (value === null || value === undefined || value === "") params.delete(key);
    else params.set(key, String(value));
  }
  return params.toString();
}

/** A tab with the period kept when supplied (`fy` `period` `from` `to` `segment`) plus tab parameters. */
export function reportHref(
  tab: ReportTab,
  period: ReportPeriod | null,
  extra: ExtraParams = {},
): string {
  return `/reports/${tab}?${withParams(period ? periodSearchParams(period) : {}, extra)}`;
}

/** The CSV / PDF of a tab with the same conditions (`/reports/export`). */
export function exportHref(
  tab: ReportTab,
  format: ExportFormat,
  period: ReportPeriod,
  extra: ExtraParams = {},
): string {
  return `/reports/export?${withParams(
    { report: tab, format, ...periodSearchParams(period) },
    extra,
  )}`;
}

/** The same period with another preset (今月 / 前月 / 今期 / 任意 keep the year and the segment). */
export function withPreset(period: ReportPeriod, preset: ReportPeriod["preset"]): ReportPeriod {
  return { ...period, preset };
}

/**
 * The general ledger's period for a drill-down: 今月 still shows every month of the year here
 * (§4, §15), so the ledger opens on the year and its movement equals the row's 合計.
 */
export function ledgerPeriodOf(period: ReportPeriod): ReportPeriod {
  if (period.preset !== "month") return period;
  return {
    ...period,
    preset: "year",
    from: period.fiscalYear.startDate,
    to: period.fiscalYear.endDate,
  };
}
