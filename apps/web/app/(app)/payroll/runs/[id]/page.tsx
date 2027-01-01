import { BooksLink } from "@/components/app-shell/books-context";
import { requirePageRole } from "@/lib/authz";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import {
  getPayrollDeliveryPlan,
  getPayrollRun,
  loadRuns,
  payrollRevisionCandidates,
  postedYearEndDelta,
  todayInJapan,
  type PayrollRunDetail,
} from "@niho-finance/db";
import { displayDate, type Money } from "@niho-finance/ledger";
import { PREMIUM_TIMING_LABELS, shiftYearMonth, yearMonthLabel } from "@niho-finance/payroll";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db, loadCompanyFeatures } from "@/lib/data";
import { entryNo, formatDateTime, formatYenDisplay } from "@/lib/format";
import { WORKER_KIND_LABELS } from "../../_lib/labels";
import {
  coverageNotes,
  runDifferences,
  scheduleTarget,
  tableTitles,
  toItemResultView,
} from "../../_lib/views";

import { DeliveryControls } from "../../_components/delivery-controls";
import { PayrollDifferences } from "../../_components/payroll-differences";
import { PayrollHeader } from "../../_components/payroll-header";
import { PayrollPeriod } from "../../_components/payroll-period";
import { PayrollStage } from "../../_components/payroll-period-select";

export const metadata: Metadata = { title: "確定した支給" };

const COLUMNS = {
  columns: "minmax(0,1.5fr) repeat(7,minmax(0,1fr))",
  mobileColumns: "minmax(0,1fr) auto",
};

const SCHEDULE_COLUMNS = {
  columns: "96px 96px minmax(0,1.4fr) 120px minmax(0,1fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[15px] font-extrabold">{title}</h2>
      {children}
    </section>
  );
}

function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[12px] font-bold text-muted">{label}</dt>
      <dd className="text-[14px]">{children}</dd>
    </div>
  );
}

function EntryRefLink({ label, entry }: { label: string; entry: PayrollRunDetail["payEntry"] }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 border-b border-border px-3.5 py-2.5 last:border-b-0">
      <span className="text-[13px] font-bold text-muted">{label}</span>
      {entry ? (
        <>
          <BooksLink
            href={`/entries/${entry.id}`}
            className="num font-bold underline underline-offset-4"
          >
            {entryNo(entry.no)}
          </BooksLink>
          <span className="num text-[13px] text-muted">{displayDate(entry.entryDate)}</span>
        </>
      ) : (
        <span className="text-[13px] text-muted">なし</span>
      )}
    </li>
  );
}

/** 確定した支給 (22-payroll §6.4): read only — the settings, the results, the tables, the entries. */
export default async function PayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageRole("payroll");
  const { id } = await params;
  const { books } = await loadCompanyFeatures();
  const prisma = await db();
  const run = await getPayrollRun(prisma, id);
  if (!run) notFound();
  const [runs, plan] = await Promise.all([
    loadRuns(prisma),
    getPayrollDeliveryPlan(prisma, "monthly", id),
  ]);
  const revisions = await payrollRevisionCandidates(prisma, run.payMonth, runs);
  const previous = runs.find(({ payMonth }) => payMonth === shiftYearMonth(run.payMonth, -1));
  const differences = runDifferences(run.items, previous?.items ?? null);
  const yearEndDeltas = await Promise.all(
    run.items.map((item) => postedYearEndDelta(prisma, "monthly", id, item.employeeId)),
  );
  const yearEndDelta = yearEndDeltas.reduce((sum, amount) => sum + amount, 0n);
  const adjustedNetPay = run.totals.netPay - yearEndDelta;
  const now = new Date();
  const published = plan?.recipients.some(({ availableAt }) => availableAt && availableAt <= now);
  const today = todayInJapan();
  const items = run.items.map((item, index) => {
    const allowances = item.input.breakdown?.allowances ?? [];
    return {
      ...toItemResultView(
        item,
        coverageNotes(item.input.coverage, item.kind, run.premiumMonth, null),
        yearEndDeltas[index] ?? 0n,
      ),
      commute: item.input.breakdown?.commutePay ?? item.input.nonTaxablePay,
      extras: allowances.reduce(
        (total, { id, kind, amount }) =>
          id === "attendance-absence" ? total : total + (kind === "payment" ? amount : -amount),
        0n,
      ),
      absence: -(allowances.find(({ id }) => id === "attendance-absence")?.amount ?? 0n),
    };
  });
  const optionalAmount = (amount: Money) => (amount === 0n ? "—" : formatYenDisplay(amount));
  const yesNo = (value: boolean) => (value ? "承認あり" : "なし");

  return (
    <>
      <PayrollHeader
        title="給与"
        section="monthly"
        actions={
          <>
            <details className="relative">
              <summary className="cursor-pointer rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-bold hover:bg-surface-2">
                書き出す
              </summary>
              <div className="absolute right-0 z-10 mt-1 grid min-w-44 gap-1 rounded-card border border-border bg-surface p-2 shadow-sm">
                <a
                  href={`/payroll/runs/${id}/csv`}
                  download
                  className={buttonClass({ size: "sm", variant: "ghost" })}
                >
                  給与の一覧（CSV）
                </a>
                <ButtonLink href={`/payables/transfers?run=${id}`} size="sm" variant="ghost">
                  振込のファイル
                </ButtonLink>
              </div>
            </details>
          </>
        }
      />
      <PayrollPeriod
        selected={{
          month: run.payMonth,
          paymentDate: run.paymentDate,
          href: `/payroll/runs/${id}`,
        }}
      />
      <div className="mb-4 space-y-3">
        <PayrollStage current={published ? "公開" : "確定"} />
        <p className="text-sm">
          {run.totals.headcount} 人 · 総支給{" "}
          <b className="num">{formatYenDisplay(run.totals.grossPay)}</b> 円 · 控除{" "}
          <b className="num">{formatYenDisplay(run.totals.totalDeductions + yearEndDelta)}</b> 円 ·
          差引支給 <b className="num">{formatYenDisplay(adjustedNetPay)}</b> 円
          {differences ? ` · 前月との差 ${differences.grossDifference} 円` : ""}
        </p>
        <p className="text-xs text-muted">
          確定済み · {formatDateTime(run.confirmedAt)} · {run.confirmedBy}
        </p>
        {plan?.recipients.length ? (
          <DeliveryControls kind="monthly" sourceId={id} plan={plan} />
        ) : null}
      </div>
      <div className="flex flex-col gap-8">
        <PayrollDifferences differences={differences} />
        {revisions.length ? (
          <p className="text-sm font-bold">
            <Link
              className="underline"
              href={`/payroll/annual/filings?year=${run.payMonth.slice(0, 4)}`}
            >
              月額変更の候補 {revisions.length} 人
            </Link>{" "}
            (届出は速やかに)
          </p>
        ) : null}
        <Section title="全員">
          <Table label="従業員ごとの結果">
            <TableHead {...COLUMNS}>
              <Th>従業員</Th>
              <Th align="right" sm="hide">
                基本給（円）
              </Th>
              <Th align="right" sm="hide">
                手当
              </Th>
              <Th align="right" sm="hide">
                通勤手当
              </Th>
              <Th align="right" sm="hide">
                欠勤控除
              </Th>
              <Th align="right" sm="hide">
                総支給
              </Th>
              <Th align="right" sm="hide">
                控除
              </Th>
              <Th align="right">差引支給</Th>
            </TableHead>
            {items.map((item) => (
              <TableRow key={item.employeeId} {...COLUMNS}>
                <Td className="min-w-0">
                  <Link
                    href={`/payroll/runs/${run.id}/payslips/${item.employeeId}`}
                    aria-label={`${item.name}の給与明細を開く`}
                    className="break-words font-bold underline underline-offset-4"
                  >
                    {item.name}
                  </Link>
                  <span className="block text-xs text-muted">
                    {[WORKER_KIND_LABELS[item.kind], item.proration].filter(Boolean).join(" · ")}
                  </span>
                  <span className="block text-xs text-muted md:hidden">
                    総支給 {item.grossPay} · 控除 {item.totalDeductions}
                  </span>
                </Td>
                <Td align="right" sm="hide">
                  {item.basePay}
                </Td>
                <Td align="right" sm="hide">
                  {optionalAmount(item.extras)}
                </Td>
                <Td align="right" sm="hide">
                  {optionalAmount(item.commute)}
                </Td>
                <Td align="right" sm="hide">
                  {optionalAmount(item.absence)}
                </Td>
                <Td align="right" sm="hide" className="font-bold">
                  {item.grossPay}
                </Td>
                <Td align="right" sm="hide">
                  {item.totalDeductions}
                </Td>
                <Td align="right" className="font-bold">
                  {item.netPay}
                  {item.yearEndDelta !== undefined ? (
                    <span className="block text-[11px] font-normal text-muted">
                      年末調整 {formatYenDisplay(item.yearEndDelta)} 円
                    </span>
                  ) : null}
                </Td>
                <Td sm="full" className="col-span-full">
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted">計算の根拠</summary>
                    <p className="my-2 break-words">{item.coverageNotes.join(" · ")}</p>
                    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                      <Setting label="社会保険">
                        {item.socialInsurance} 円 · {item.socialInsuranceDetail}
                      </Setting>
                      <Setting label="雇用保険">
                        {item.employmentInsurance ? `${item.employmentInsurance} 円` : "なし"}
                      </Setting>
                      <Setting label="源泉の対象額">{item.withholdingBase} 円</Setting>
                      <Setting label="源泉所得税">
                        {item.incomeTax} 円
                        {item.incomeTaxDetail ? ` · ${item.incomeTaxDetail}` : ""}
                      </Setting>
                      <Setting label="住民税">{item.residentTax} 円</Setting>
                    </dl>
                    {item.attendanceNotes.length ? (
                      <ul className="mt-2 space-y-1 break-words text-muted">
                        {item.attendanceNotes.map((note, index) => (
                          <li key={index}>{note}</li>
                        ))}
                      </ul>
                    ) : null}
                  </details>
                </Td>
              </TableRow>
            ))}
            <TableRow {...COLUMNS} className="bg-surface-2 font-bold">
              <Td>合計（{run.totals.headcount} 人）</Td>
              <Td sm="hide" />
              <Td sm="hide" />
              <Td sm="hide" />
              <Td sm="hide" />
              <Td align="right" sm="hide">
                {formatYenDisplay(run.totals.grossPay)}
              </Td>
              <Td align="right" sm="hide">
                {formatYenDisplay(run.totals.totalDeductions + yearEndDelta)}
              </Td>
              <Td align="right">{formatYenDisplay(adjustedNetPay)}</Td>
            </TableRow>
          </Table>
          {run.items
            .filter((item) => item.adjustmentNote)
            .map((item) => (
              <p key={item.employeeId} className="text-[12px] text-muted">
                調整のメモ（{item.name}）: {item.adjustmentNote}
              </p>
            ))}
        </Section>

        <details>
          <summary className="mb-3 cursor-pointer text-sm font-bold">支給の設定</summary>
          <dl className="grid gap-4 rounded-card border border-border bg-surface p-4 sm:grid-cols-2 md:grid-cols-3">
            <Setting label="支払日">
              <span className="num">{displayDate(run.paymentDate)}</span>
            </Setting>
            <Setting label="社会保険料の控除">
              {PREMIUM_TIMING_LABELS[run.premiumTiming]}（{yearMonthLabel(run.premiumMonth)}分）
            </Setting>
            <Setting label="支払元">
              {run.payFromWallet ? run.payFromWallet.name : "未払金〔給与〕に計上"}
            </Setting>
            <Setting label="源泉所得税の納期の特例">{yesNo(run.withholdingSpecialDue)}</Setting>
            <Setting label="住民税の納期の特例">{yesNo(run.residentTaxSpecialDue)}</Setting>
            <Setting label="使った表の版">{tableTitles(run.tables).join(" / ")}</Setting>
          </dl>
        </details>

        {books && (
          <details>
            <summary className="cursor-pointer font-bold">仕訳を見る</summary>

            <ul className="mt-2 rounded-card border border-border bg-surface">
              <EntryRefLink label="本人分（給与）" entry={run.payEntry} />
              <EntryRefLink
                label={`会社負担（法定福利費 ${yearMonthLabel(run.premiumMonth)}分 ${formatYenDisplay(run.totals.employerTotal)} 円）`}
                entry={run.employerEntry}
              />
            </ul>
          </details>
        )}

        <Section title="納付の予定">
          {run.schedule.length === 0 ? (
            <p className="text-[13px] text-muted">この支給の納付予定なし</p>
          ) : (
            <>
              <Table label="納付の予定">
                <TableHead {...SCHEDULE_COLUMNS}>
                  <Th>区分</Th>
                  <Th sm="hide">期限</Th>
                  <Th sm="hide">対象</Th>
                  <Th align="right">額（円）</Th>
                  <Th sm="hide">状態</Th>
                </TableHead>
                {run.schedule.map((row) => (
                  <TableRow key={row.id} {...SCHEDULE_COLUMNS} muted={row.completedAt !== null}>
                    <Td className="font-bold">
                      {row.categoryLabel}
                      <span className="block text-[12px] font-normal text-muted md:hidden">
                        {scheduleTarget(row.title)} · 期限{" "}
                        <span className="num">{displayDate(row.dueDate)}</span>
                      </span>
                    </Td>
                    <Td sm="hide" className="num text-[13px]">
                      {displayDate(row.dueDate)}
                    </Td>
                    <Td sm="hide" className="text-[13px]">
                      {scheduleTarget(row.title)}
                    </Td>
                    <Td align="right" className="font-bold">
                      {formatYenDisplay(row.amount)}
                    </Td>
                    <Td sm="full" className="text-[13px] text-muted">
                      {row.completedAt ? (
                        <>
                          納付済み
                          {books && row.paymentEntry ? (
                            <>
                              {" "}
                              <BooksLink
                                href={`/entries/${row.paymentEntry.id}`}
                                className="font-bold text-text underline underline-offset-4"
                              >
                                {entryNo(row.paymentEntry.no)}
                              </BooksLink>
                            </>
                          ) : null}
                        </>
                      ) : row.dueDate < today ? (
                        <span className="font-bold text-warn">期限を過ぎています</span>
                      ) : (
                        "未納付"
                      )}
                    </Td>
                  </TableRow>
                ))}
              </Table>
              <p className="text-[12px] text-muted">
                <Link href="/payroll#payments" className="font-bold underline underline-offset-4">
                  納付の予定
                </Link>
              </p>
            </>
          )}
        </Section>
      </div>
    </>
  );
}
