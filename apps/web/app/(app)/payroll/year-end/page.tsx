import { BooksLink } from "@/components/app-shell/books-context";
import { requirePageRole } from "@/lib/authz";
import {
  getYearEndSettlementSetting,
  listYearEndSubmissions,
  loadYearEnd,
  pendingPriorYearEnd,
  todayInJapan,
  type YearEndOverview,
} from "@niho-finance/db";
import { addDays, dateParts } from "@niho-finance/ledger";
import { PayrollTableMissingError } from "@niho-finance/payroll";
import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/form";
import { PayrollHeader } from "../_components/payroll-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { actor } from "@/lib/actor";
import { db, loadCompanyFeatures } from "@/lib/data";
import { entryNo, formatDateTime, formatYenDisplay } from "@/lib/format";
import { TABLE_MISSING_HINT, TAX_COLUMN_LABELS, WORKER_KIND_LABELS } from "../_lib/labels";
import { settlementText } from "../_lib/year-end-views";

import { YearEndIntakeControls } from "./intake-controls";

export const metadata: Metadata = { title: "年末調整" };

const COLUMNS = {
  columns:
    "minmax(0,1.3fr) minmax(0,1fr) minmax(0,0.9fr) minmax(0,0.9fr) minmax(0,1.2fr) minmax(0,1.4fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

function readYear(value: string | string[] | undefined, fallback: number): number {
  if (typeof value !== "string" || !/^\d{4}$/.test(value)) return fallback;
  const year = Number(value);
  return year >= 2000 && year <= 2100 ? year : fallback;
}

/**
 * 年末調整 (22-payroll §11.5) of `?year=YYYY` (this year when missing): everyone of the year with the
 * declaration's state, the estimated 過不足 and whether it can be confirmed.
 */
export default async function YearEndListPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("payroll");
  const { year: yearParam, status } = await searchParams;
  const current = dateParts(todayInJapan()).year;
  const prisma = await db();
  const priorPending = await pendingPriorYearEnd(prisma, current);
  const year = readYear(yearParam, priorPending ? current - 1 : current);
  const reviewer = await actor();
  const [requests, settlement, { yearEndSelfService }] = await Promise.all([
    listYearEndSubmissions(prisma, year, reviewer),
    getYearEndSettlementSetting(prisma, year),
    loadCompanyFeatures(),
  ]);
  const byEmployee = new Map(requests.map((request) => [request.employeeId, request]));
  const labels = {
    requested: "依頼済み",
    draft: "入力中",
    submitted: "提出済み",
    returned: "差戻し",
    accepted: "確認済み",
  };

  const filters = [
    { key: "all", label: "すべて" },
    { key: "unrequested", label: "依頼前" },
    { key: "requested", label: labels.requested },
    { key: "draft", label: labels.draft },
    { key: "submitted", label: labels.submitted },
    { key: "returned", label: labels.returned },
    { key: "accepted", label: labels.accepted },
  ];
  const activeFilter = filters.find(({ key }) => key === status)?.key ?? "all";
  let overview: YearEndOverview | null = null;
  let missing: string | null = null;
  try {
    overview = await loadYearEnd(prisma, year, reviewer);
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    missing = `${error.message}。${TABLE_MISSING_HINT}`;
  }

  const rows = overview?.rows ?? [];
  const eligible = rows.filter((row) => !row.notAdjustedReason);
  const stateOf = (employeeId: string) => byEmployee.get(employeeId)?.status ?? "unrequested";
  const filteredRows = rows.filter(
    ({ employee, notAdjustedReason }) =>
      activeFilter === "all" || (!notAdjustedReason && stateOf(employee.id) === activeFilter),
  );

  return (
    <>
      <PayrollHeader
        section="annual"
        title="年末調整"
        meta={`${year} 年分`}
        back={{ href: "/payroll/annual", label: "給与 › 年次" }}
      />
      <div className="flex flex-col gap-6">
        <form
          action="/payroll/year-end"
          method="get"
          className="flex flex-wrap items-end gap-x-4 gap-y-3"
        >
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-[12px] font-bold text-muted">年分</span>
            <Input
              name="year"
              type="number"
              inputMode="numeric"
              min={2000}
              max={2100}
              defaultValue={year}
              className="w-[120px]"
            />
          </label>
          <button type="submit" className={buttonClass({ size: "sm" })}>
            表示
          </button>
        </form>

        {priorPending ? (
          <p className="mb-3 text-sm font-bold">前年分 未確定 {priorPending} 人</p>
        ) : null}
        {missing ? (
          <p
            role="alert"
            className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-[14px] text-danger"
          >
            {missing}
          </p>
        ) : overview ? (
          <>
            <YearEndIntakeControls
              canRequest={yearEndSelfService}
              year={year}
              dueDefault={addDays(todayInJapan(), 14)}
              target={settlement.target}
              approved={settlement.januaryApproved}
              people={eligible
                .filter(({ employee }) => employee.isActive && employee.taxColumn === "kou")
                .map(({ employee }) => ({ id: employee.id, name: employee.name }))}
            />
            <p className="text-sm">
              {yearEndSelfService
                ? `確認済み ${eligible.filter(({ employee }) => stateOf(employee.id) === "accepted").length} 人 · `
                : null}
              反映する支給 {settlement.label}
            </p>
            {!overview.decemberRun ? (
              <p className="text-sm text-muted">{year} 年 12 月の支給待ち</p>
            ) : null}

            {rows.length && yearEndSelfService ? (
              <nav aria-label="申告の絞り込み" className="flex flex-wrap gap-1.5">
                {filters.map(({ key, label }) => {
                  const count =
                    key === "all"
                      ? rows.length
                      : eligible.filter(({ employee }) => stateOf(employee.id) === key).length;
                  return (
                    <Link
                      key={key}
                      href={`/payroll/year-end?year=${year}${key === "all" ? "" : `&status=${key}`}`}
                      aria-current={activeFilter === key ? "page" : undefined}
                      className={buttonClass({
                        size: "sm",
                        variant: activeFilter === key ? "primary" : "secondary",
                        className: "rounded-full",
                      })}
                    >
                      {label} {count}
                    </Link>
                  );
                })}
              </nav>
            ) : null}
            {rows.length === 0 ? (
              <EmptyState
                title={`${year} 年分の対象者がいません`}
                action={
                  <ButtonLink href="/payroll/employees?add=1" variant="primary" size="sm">
                    従業員を追加
                  </ButtonLink>
                }
              />
            ) : filteredRows.length === 0 ? (
              <p className="text-sm text-muted">この状態の申告はありません</p>
            ) : (
              <Table label={`${year} 年分の年末調整`}>
                <TableHead {...COLUMNS}>
                  <Th>名前</Th>
                  <Th sm="hide">申告</Th>
                  <Th align="right" sm="hide">
                    年税額（円）
                  </Th>
                  <Th align="right" sm="hide">
                    徴収済み（円）
                  </Th>
                  <Th>過不足</Th>
                  <Th sm="hide">状態</Th>
                </TableHead>
                {filteredRows.map((row) => {
                  const request = row.notAdjustedReason
                    ? undefined
                    : byEmployee.get(row.employee.id);
                  const selfStatus = request?.status;
                  const declared = row.notAdjustedReason ? null : row.declaredDependents;
                  const href = `/payroll/year-end/${year}/${row.employee.id}`;
                  const state =
                    row.notAdjustedReason ??
                    (row.confirmed
                      ? `確定済み · ${formatDateTime(row.confirmed.confirmedAt)}`
                      : row.blockers.length === 0
                        ? "確定できます"
                        : (row.blockers[0] ?? ""));
                  return (
                    <TableRow key={row.employee.id} {...COLUMNS}>
                      <Td className="font-bold">
                        <Link
                          href={href}
                          className="inline-flex min-h-11 items-center break-words underline-offset-4 hover:underline"
                        >
                          {row.employee.name}
                          {row.prior ? " · 導入前" : null}
                        </Link>
                        {selfStatus === "submitted" || request?.returnRequestedAt ? (
                          <Link
                            className="flex min-h-11 items-center text-xs underline"
                            href={href}
                          >
                            {request?.returnRequestedAt
                              ? "本人から差戻し依頼 · 内容を確かめる"
                              : "内容を確かめる"}
                          </Link>
                        ) : null}
                        <span className="block text-[11px] font-normal text-muted">
                          {WORKER_KIND_LABELS[row.employee.kind]} ·{" "}
                          {TAX_COLUMN_LABELS[row.employee.taxColumn]}
                          {row.employee.isActive ? "" : " · 無効"}
                        </span>
                        {declared !== null && declared !== row.ledgerDependents ? (
                          <span className="block break-words text-xs font-medium">
                            扶養親族等 · 申告 {declared} 人 / 台帳 {row.ledgerDependents} 人
                          </span>
                        ) : null}
                        {request?.selfReview ? (
                          <span className="block text-xs font-medium text-muted">本人の申告</span>
                        ) : null}
                      </Td>
                      <Td sm="hide" className="text-[13px]">
                        {row.notAdjustedReason
                          ? "—"
                          : selfStatus
                            ? labels[selfStatus]
                            : row.declaration
                              ? `保存済み · ${formatDateTime(row.declaration.updatedAt)}`
                              : yearEndSelfService
                                ? "依頼前"
                                : "—"}
                      </Td>
                      <Td align="right" sm="hide">
                        {formatYenDisplay(row.result.annualTax)}
                      </Td>
                      <Td align="right" sm="hide">
                        {formatYenDisplay(row.result.withheld)}
                      </Td>
                      <Td className="text-[13px] font-bold">
                        {settlementText(row.result)}
                        {row.confirmed ? null : (
                          <span className="block text-[11px] font-normal text-muted">概算</span>
                        )}
                      </Td>
                      <Td sm="hide" className="text-[13px]">
                        {state}
                        {row.confirmed?.settlementEntry ? (
                          <BooksLink
                            href={`/entries/${row.confirmed.settlementEntry.id}`}
                            className="num ml-2 font-bold underline underline-offset-4"
                          >
                            {entryNo(row.confirmed.settlementEntry.no)}
                          </BooksLink>
                        ) : null}
                      </Td>
                    </TableRow>
                  );
                })}
              </Table>
            )}
          </>
        ) : null}
      </div>
    </>
  );
}
