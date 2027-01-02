import { todayInJapan } from "@niho-finance/db";
import {
  resolveReportPeriod,
  compareSegments,
  PERIOD_PRESETS,
  segmentLabels,
} from "@niho-finance/reports";
import type { ReportPeriod, ReportSource } from "@niho-finance/reports";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { reportHref, withPreset, type ExtraParams } from "../_lib/query";
import { SEGMENT_TABS, type ReportTab } from "../_lib/tabs";
import { AutoSubmitSelect } from "./auto-submit-select";
import { ReportSelect } from "./report-select";

export const COMPACT_CONTROL = "w-auto min-h-11 max-w-full py-1 text-[13px]";

/**
 * The period selector keeps the current report conditions; the GET form applies the segment
 * and the dates of a custom period (14-reports §2).
 */
export function ConditionForm({
  tab,
  source,
  period,
  hidden = {},
  linkParams = {},
  controls,
  segmentSwitch,
}: {
  tab: ReportTab;
  source: ReportSource;
  period: ReportPeriod;
  /** Tab parameters kept when the conditions change (総勘定元帳's account …). */
  hidden?: ExtraParams;
  /** Tab parameters that are controls of the form and kept by the 今月 / 前月 / 今期 / 任意 links. */
  linkParams?: ExtraParams;
  /** Tab controls inside the form (仕訳帳's state). */
  controls?: ReactNode;
  /** Overrides whether the tab shows the segment switch (集計 hides it on the segment axis). */
  segmentSwitch?: boolean;
}) {
  const years = [...source.fiscalYears].sort((a, b) => a.no - b.no);
  const segments = source.segments.filter((segment) => segment.isActive).sort(compareSegments);
  const labels = segmentLabels(segments);
  const showSegment = segmentSwitch ?? SEGMENT_TABS.has(tab);
  const previous = resolveReportPeriod({ period: "last-month" }, years, todayInJapan());
  const presetsFor = (year: ReportPeriod["fiscalYear"]) =>
    PERIOD_PRESETS.filter(
      (preset) =>
        preset !== "last-month" ||
        (previous?.preset === "last-month" && previous.fiscalYear.id === year.id),
    );
  const custom = period.preset === "custom";
  const keep = Object.entries(hidden).filter(
    (entry): entry is [string, string | number] =>
      entry[1] !== null && entry[1] !== undefined && entry[1] !== "",
  );
  const presetExtra = { ...linkParams, ...Object.fromEntries(keep) };
  const periodHref = (year: ReportPeriod["fiscalYear"], preset: ReportPeriod["preset"]) => {
    const range =
      year.id === period.fiscalYear.id
        ? period
        : { ...period, fiscalYear: year, from: year.startDate, to: year.endDate };
    return reportHref(tab, withPreset(range, preset), presetExtra);
  };
  const periodLabel = (year: ReportPeriod["fiscalYear"], preset: ReportPeriod["preset"]) => {
    const title = `第${year.no}期`;
    if (preset === "custom") return `${title} · 任意の期間…`;
    if (preset === "last-month") return `${title} · 前月`;
    if (preset === "month") return `${title} · 今月`;
    return `${title}（${year.startDate.replaceAll("-", "/")} – ${year.endDate.replaceAll("-", "/")}）`;
  };

  return (
    <form
      method="get"
      action={`/reports/${tab}`}
      aria-label="表示の条件"
      className="flex min-w-0 max-w-full flex-wrap items-center gap-2"
    >
      <input type="hidden" name="fy" value={period.fiscalYear.no} />
      <input type="hidden" name="period" value={period.preset} />
      <ReportSelect
        label="期間"
        className={`${COMPACT_CONTROL} max-w-full`}
        current={periodHref(period.fiscalYear, period.preset)}
        groups={years.map((year) => ({
          label: `第${year.no}期`,
          entries: presetsFor(year).map((preset) => ({
            href: periodHref(year, preset),
            label: periodLabel(year, preset),
          })),
        }))}
      />
      <noscript>
        <ul className="flex flex-wrap gap-2 text-[13px]">
          {years.flatMap((year) =>
            presetsFor(year).map((preset) => (
              <li key={`${year.no}-${preset}`}>
                <Link className="underline" href={periodHref(year, preset)}>
                  {periodLabel(year, preset)}
                </Link>
              </li>
            )),
          )}
        </ul>
      </noscript>

      {custom ? (
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Input
            type="date"
            name="from"
            aria-label="開始日"
            defaultValue={period.from}
            min={period.fiscalYear.startDate}
            max={period.fiscalYear.endDate}
            className={COMPACT_CONTROL}
          />
          <span aria-hidden="true" className="text-muted">
            –
          </span>
          <Input
            type="date"
            name="to"
            aria-label="終了日"
            defaultValue={period.to}
            min={period.fiscalYear.startDate}
            max={period.fiscalYear.endDate}
            className={COMPACT_CONTROL}
          />
        </span>
      ) : null}

      {showSegment ? (
        <AutoSubmitSelect
          name="segment"
          aria-label="セグメント"
          defaultValue={period.segmentId ?? ""}
          className={COMPACT_CONTROL}
        >
          <option value="">セグメント: すべて</option>
          {segments.map((segment) => (
            <option key={segment.id} value={segment.id}>
              {labels.get(segment.id) ?? segment.name}
            </option>
          ))}
          {period.segmentId && !segments.some((segment) => segment.id === period.segmentId) ? (
            <option value={period.segmentId}>
              {source.segments.find((segment) => segment.id === period.segmentId)?.name}
            </option>
          ) : null}
        </AutoSubmitSelect>
      ) : period.segmentId ? (
        <input type="hidden" name="segment" value={period.segmentId} />
      ) : null}

      {controls}
      {keep.map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}

      {custom ? (
        <Button type="submit" size="sm" className="min-h-11">
          表示
        </Button>
      ) : (
        <noscript>
          <Button type="submit" size="sm">
            表示
          </Button>
        </noscript>
      )}
    </form>
  );
}
