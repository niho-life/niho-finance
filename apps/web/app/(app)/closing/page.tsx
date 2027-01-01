import Link from "next/link";
import { FilingPanel } from "./_filing/panel";
import {
  listBookComments,
  closingQuerySchema,
  findClosingYear,
  loadEntryFormOptions,
  loadYearEndBalances,
  loadYearEndChecklist,
  summarizeOpenBookChecks,
  type ClosingYearOption,
  type YearEndChecklist,
  type YearEndStep,
} from "@niho-finance/db";
import {
  addDays,
  CORPORATE_SEGMENT_CODE,
  DEPRECIATION_METHOD_LABELS,
  displayDate,
  FISCAL_YEAR_STATUS_LABELS,
  formatYenInput,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { closingTab } from "@/components/app-shell/nav-items";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { InfoButton } from "@/components/ui/info-button";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime, formatPeriod, formatYenDisplay } from "@/lib/format";
import { InventorySheet } from "./_components/inventory-sheet";
import { AccrualSheet, type AccrualAccountOption } from "./_components/accrual-sheet";
import { CheckToggle } from "./_components/check-toggle";
import { CloseYearButton } from "./_components/close-year-button";
import { consumptionTaxHref } from "./statements/_lib/links";
import { ConsumptionTaxSheet } from "./_components/consumption-tax-sheet";
import { CorporateTaxForm } from "./_components/corporate-tax-form";
import {
  DepreciationTables,
  PostDepreciationButton,
  type DeferredView,
  type DepreciationAssetView,
  type StepMode,
} from "./_components/depreciation-step";
import { Band, Facts, Note } from "./_components/parts";
import { PrepaidExpenses } from "./_components/monthly-adjustments";
import { MonthlyReview } from "./_components/monthly-review";
import {
  AccrualsDetails,
  AdjustingEntries,
  BalancesDetails,
  ClosingBalances,
  ConsumptionTaxDetails,
  CorporateTaxDetails,
} from "./_components/step-details";
import { StepItem } from "./_components/step-item";
import { CommentPanel } from "../_comments/comment-panel";
import {
  CancelYearEndButton,
  ReopenYearButton,
  StartYearEndButton,
  type TransitionYear,
} from "./_components/year-end-transitions";

export async function generateMetadata({ searchParams }: PageProps<"/closing">): Promise<Metadata> {
  return { title: closingTab((await searchParams).tab).label };
}

/** The year select of the header (GET, sent on change; 表示 without JS). */
function YearSelect({
  years,
  current,
  tab = "year-end",
}: {
  years: readonly ClosingYearOption[];
  current: number;
  tab?: "year-end" | "filing";
}) {
  return (
    <form method="get" action="/closing" className="flex items-center gap-2">
      <input type="hidden" name="tab" value={tab} />
      <AutoSubmitSelect
        name="year"
        aria-label="会計期間"
        defaultValue={String(current)}
        className="min-h-8 w-auto py-1 text-[13px]"
      >
        {years.map((year) => (
          <option key={year.id} value={year.no}>
            第 {year.no} 期
          </option>
        ))}
      </AutoSubmitSelect>
      <noscript>
        <Button type="submit" size="sm">
          表示
        </Button>
      </noscript>
    </form>
  );
}

/** The state band and its transition (16 §3). */
function StateBand({
  checklist,
  canManageYear,
  unfinished,
}: {
  checklist: YearEndChecklist;
  canManageYear: boolean;
  unfinished: readonly string[];
}) {
  const year = checklist.fiscalYear;
  const transitionYear: TransitionYear = {
    id: year.id,
    no: year.no,
    status: year.status,
    endDate: year.endDate,
    lockedThrough: year.lockedThrough,
  };
  if (year.status === "closing") {
    return (
      <Band actions={canManageYear ? <CancelYearEndButton year={transitionYear} /> : undefined}>
        決算整理中 · 通常の仕訳を直すには管理者が決算整理をやめます
      </Band>
    );
  }
  if (year.status === "closed") {
    const nextClosed = checklist.next?.status === "closed";
    return (
      <Band
        actions={
          nextClosed || !canManageYear ? undefined : <ReopenYearButton year={transitionYear} />
        }
      >
        締め済み · 仕訳を直すには管理者が締めを戻します
        {nextClosed ? ` · 第 ${checklist.next?.no ?? year.no + 1} 期も締め済み` : null}
      </Band>
    );
  }
  if (checklist.canStart) {
    return (
      <Band
        actions={
          canManageYear ? (
            <StartYearEndButton
              year={transitionYear}
              normalEntryCount={checklist.normalEntryCount}
              unfinished={unfinished}
              lockedThroughAfterStart={checklist.lockedThroughAfterStart}
            />
          ) : undefined
        }
      >
        期末経過 · {canManageYear ? "決算整理未着手" : "管理者が決算整理を始めます"}
      </Band>
    );
  }
  return <Band>{checklist.startBlockedReason ?? "決算整理を開始できません"}</Band>;
}

function checkRecord(record: { at: string; actor: string } | null) {
  return record ? { actor: record.actor, at: formatDateTime(record.at) } : null;
}

const WAIT_FOR_START = "決算整理を始めると計上できます";

function Waiting({ children }: { children: ReactNode }) {
  return <span className="text-[13px] text-muted">{children}</span>;
}

/** 決算 (16 §3): the checklist of 第 n 期, its state and the transitions. */
export default async function ClosingPage({ searchParams }: PageProps<"/closing">) {
  const params = await searchParams;
  const tab = closingTab(params.tab);
  if (tab.key !== "year-end" && tab.key !== "filing") {
    const user = await currentUser();
    const canRecord =
      user.state !== "unregistered" && (user.role === "owner" || user.role === "accountant");
    return (
      <MonthlyReview
        canChangeClose={user.state !== "unregistered" && user.role === "owner"}
        params={params}
        canRecord={canRecord}
      />
    );
  }
  const query = closingQuerySchema.parse(params);
  const prisma = await db();
  const [found, user] = await Promise.all([findClosingYear(prisma, query.year), currentUser()]);
  const viewer = user.state === "registered" && user.role === "viewer";
  const canManageYear = user.state !== "unregistered" && user.role === "owner";
  if (viewer && tab.key === "filing") redirect("/closing?tab=year-end");
  if (!found) {
    return (
      <>
        {viewer ? null : <SectionTabs section="closing" current={tab.key} />}
        <PageHeader title={tab.label} />
        <EmptyState
          title="会計期間がありません"
          action={
            viewer ? undefined : (
              <ButtonLink href="/settings/fiscal-years" size="sm">
                会計期間を設定
              </ButtonLink>
            )
          }
        />
      </>
    );
  }

  if (tab.key === "filing") {
    const { selected, years } = found;
    return (
      <>
        <SectionTabs section="closing" current="filing" year={selected.no} />
        <PageHeader
          title={tab.label}
          meta={`第 ${selected.no} 期`}
          actions={
            years.length > 1 ? (
              <YearSelect years={years} current={selected.no} tab="filing" />
            ) : undefined
          }
        />
        <FilingPanel key={selected.id} fiscalYearId={selected.id} no={selected.no} />
      </>
    );
  }

  const [checklist, threads] = await Promise.all([
    loadYearEndChecklist(prisma, found.selected.id),
    listBookComments(prisma, "closing", found.selected.id),
  ]);
  const year = checklist.fiscalYear;
  const unfinished = checklist.steps
    .filter((step) => step.no <= 3 && step.state === "todo")
    .map((step) => `${step.label} · ${step.summary}`);
  const replyTo = typeof params.reply === "string" ? params.reply : undefined;
  function commentsFor(step: YearEndStep) {
    return (
      <CommentPanel
        compact
        subject={{ target: "closing", targetId: year.id, step: step.key }}
        threads={threads.filter((thread) => thread.step === step.key)}
        replyTo={replyTo}
        canResolve={!viewer}
      />
    );
  }
  if (viewer) {
    return (
      <>
        <PageHeader
          title={tab.label}
          meta={`第 ${year.no} 期`}
          back={{ href: "/actions?category=deadline", label: "要対応" }}
          actions={
            found.years.length > 1 ? (
              <YearSelect years={found.years} current={year.no} />
            ) : undefined
          }
        />
        <ol aria-label={`第 ${year.no} 期の決算の項目`}>
          {checklist.steps.map((step) => (
            <StepItem key={step.key} step={step} open={false} footer={commentsFor(step)} />
          ))}
        </ol>
      </>
    );
  }

  const mode: StepMode =
    year.status === "closing" ? "closing" : year.status === "closed" ? "closed" : "open";
  const readOnly = mode === "closed";
  const balances = mode === "closed" ? await loadYearEndBalances(prisma, year.id) : null;
  const [formOptions, bookChecks] =
    mode === "closing"
      ? await Promise.all([
          loadEntryFormOptions(prisma),
          summarizeOpenBookChecks(prisma, year.startDate, year.endDate),
        ])
      : ([null, null] as const);
  const { segments: showSegments } = await loadCompanyFeatures();
  const endDate = displayDate(year.endDate);
  const openKey = checklist.steps.find((step) => step.state === "todo")?.key ?? null;

  const showMonthly = checklist.depreciation.some((item) => item.monthlyPosted > 0n);
  const assets: DepreciationAssetView[] = checklist.depreciation.map((row) => ({
    assetId: row.assetId,
    name: row.name,
    methodLabel: DEPRECIATION_METHOD_LABELS[row.method],
    accumulatedBefore: formatYenDisplay(row.accumulatedBefore),
    amount: formatYenDisplay(row.amount),
    monthly: showMonthly
      ? {
          posted: formatYenDisplay(row.monthlyPosted),
          remaining: formatYenDisplay(row.remaining),
          complete: row.remaining === 0n,
        }
      : null,
    disposalReason: row.disposalReason,
    entries: row.entries.map((entry) => ({ id: entry.id, no: entry.no })),
  }));
  const deferred: DeferredView[] = checklist.deferred.map((row) => ({
    accountId: row.accountId,
    needsPaidOn: row.needsPaidOn,
    name: row.accountName,
    amounts: {
      five_years: { text: formatYenDisplay(row.fiveYears), zero: row.fiveYears <= 0n },
      full: { text: formatYenDisplay(row.full), zero: row.full <= 0n },
    },
    postedAmount: formatYenDisplay(row.amortizedThisYear),
    balance: formatYenDisplay(row.balance),
    posted: row.posted ? { id: row.posted.id, no: row.posted.no } : null,
    finished: !row.posted && row.cost - row.amortizedBefore <= 0n,
  }));
  const unposted = checklist.depreciation.filter((row) => row.remaining > 0n);
  const blockedAssets = checklist.depreciation.filter(
    (row) => row.disposalReason && (row.remaining > 0n || row.entries.length),
  );
  const excess = checklist.depreciation.some((row) => row.remaining < 0n);

  const accrualAccounts: AccrualAccountOption[] = (formOptions?.accounts ?? [])
    .filter(
      (account) => account.isActive && (account.kind === "expense" || account.kind === "revenue"),
    )
    .map((account) => ({
      id: account.id,
      label: account.name,
      kind: account.kind === "revenue" ? "revenue" : "expense",
      defaultSegmentId: account.defaultSegmentId,
    }));
  const segments = (formOptions?.segments ?? []).filter((segment) => segment.isActive);
  const corporateSegmentId =
    segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? null;

  const tax = checklist.consumptionTax;
  const corporate = checklist.corporateTax;
  const netIncome = checklist.closing.netIncome;

  function stepParts(step: YearEndStep): { details?: ReactNode; actions?: ReactNode } {
    switch (step.key) {
      case "balances":
        return {
          details: <BalancesDetails wallets={checklist.wallets} endDate={endDate} />,
          actions: (
            <CheckToggle
              fiscalYearId={year.id}
              checkKey="balances"
              record={checkRecord(checklist.checks.balances)}
              label="照合した"
              doneText="照合しました"
              subject="残高の照合"
              readOnly={readOnly}
            />
          ),
        };
      case "depreciation":
        return {
          details: (
            <DepreciationTables
              fiscalYearId={year.id}
              endDate={endDate}
              mode={mode}
              assets={assets}
              deferred={deferred}
              assetMismatch={checklist.assetMismatch}
            />
          ),
          actions: (
            <>
              {blockedAssets.map((row) => (
                <Link
                  key={row.assetId}
                  href={`/closing/assets/${row.assetId}`}
                  className="min-w-0 break-words text-sm underline"
                >
                  {row.disposalReason}
                </Link>
              ))}
              {mode === "closing" && excess ? (
                <span className="text-sm text-danger">
                  月次で登録した額が当期の額を超えています。月次の償却を取り消してください
                </span>
              ) : mode === "closing" &&
                unposted.length > 0 &&
                !blockedAssets.some((row) => row.remaining > 0n) ? (
                <PostDepreciationButton
                  fiscalYearId={year.id}
                  endDate={endDate}
                  count={unposted.length}
                  total={formatYenDisplay(unposted.reduce((sum, row) => sum + row.remaining, 0n))}
                />
              ) : null}
              <ButtonLink href="/closing/assets" variant="secondary" size="sm">
                固定資産台帳を開く
              </ButtonLink>
            </>
          ),
        };
      case "inventory": {
        const inventory = checklist.inventory;
        if (!inventory) return {};
        return {
          details: inventory.zeroMemo ? <p>{inventory.zeroMemo}</p> : undefined,
          actions: readOnly ? undefined : (
            <InventorySheet
              fiscalYearId={year.id}
              canPost={mode === "closing"}
              opening={formatYenInput(inventory.opening)}
              endDate={endDate}
              posted={inventory.posted}
              zero={inventory.zeroMemo !== null}
              entries={checklist.adjustingEntries
                .filter((entry) => entry.purpose === "inventory")
                .map(({ id, no }) => ({ id, no }))}
            />
          ),
        };
      }
      case "accruals":
        return {
          details: (
            <>
              {checklist.prepaid && (
                <PrepaidExpenses
                  data={checklist.prepaid}
                  month={year.endDate.slice(0, 7)}
                  yearId={year.id}
                  canRecord={mode === "closing" && !viewer}
                />
              )}
              <AccrualsDetails rows={checklist.accruals.entries} readOnly={readOnly} />
            </>
          ),
          actions: (
            <>
              {mode === "closing" ? (
                <AccrualSheet
                  fiscalYearId={year.id}
                  endDate={endDate}
                  accounts={accrualAccounts}
                  segments={segments.map((segment) => ({ id: segment.id, name: segment.name }))}
                  showSegments={showSegments}
                  corporateSegmentId={corporateSegmentId}
                  reversalAvailable={checklist.accruals.reversalAvailable}
                  reversalBlockedReason={checklist.accruals.reversalBlockedReason}
                  nextStartDate={checklist.next ? displayDate(checklist.next.startDate) : null}
                  hasSupplies={checklist.accruals.suppliesAccount !== null}
                />
              ) : mode === "open" ? (
                <Waiting>決算整理を始めると登録できます</Waiting>
              ) : null}
              <CheckToggle
                fiscalYearId={year.id}
                checkKey="accruals"
                record={checkRecord(checklist.checks.accruals)}
                label="確認した"
                doneText="確認しました"
                subject="前払・未払"
                readOnly={readOnly}
              />
              <InfoButton label="前払・未払の確認">
                該当がない場合も「確認した」を押します。確認者と日時を記録します。仕訳は作成されません。
              </InfoButton>
            </>
          ),
        };
      case "consumption_tax":
        if (!tax.applicable) return {};
        return {
          details: (
            <ConsumptionTaxDetails
              summaryHref={consumptionTaxHref(year.no)}
              tax={tax}
              readOnly={readOnly}
            />
          ),
          actions:
            mode === "closing" && !tax.posted ? (
              <ConsumptionTaxSheet
                fiscalYearId={year.id}
                endDate={endDate}
                exclusive={tax.accountingMethod === "tax_exclusive"}
                outputTax={formatYenDisplay(tax.outputTaxBalance)}
                inputTax={formatYenDisplay(tax.inputTaxBalance)}
                summaryHref={consumptionTaxHref(year.no)}
                suggestedFrom={tax.suggestedFrom}
                suggested={
                  tax.suggestedPayable === null ? "" : formatYenInput(tax.suggestedPayable)
                }
              />
            ) : mode === "open" ? (
              <Waiting>{WAIT_FOR_START}</Waiting>
            ) : undefined,
        };
      case "corporate_tax":
        return {
          details: <CorporateTaxDetails summary={corporate} readOnly={readOnly} />,
          actions:
            mode === "closing" &&
            (!corporate.posted || corporate.reviewedIncome !== corporate.pretaxIncome) ? (
              <div className="flex flex-wrap items-center gap-2">
                {!corporate.posted && corporate.estimate.total !== 0n ? (
                  <CorporateTaxForm
                    fiscalYearId={year.id}
                    endDate={endDate}
                    estimate={formatYenDisplay(corporate.estimate.total)}
                    missingBefore={corporate.missingBefore}
                    booked={formatYenDisplay(corporate.booked)}
                    suggested={
                      corporate.suggested === 0n ? "" : formatYenInput(corporate.suggested)
                    }
                  />
                ) : (
                  <CheckToggle
                    fiscalYearId={year.id}
                    checkKey="corporate_tax"
                    record={null}
                    label={corporate.posted ? "法人税等を見直した" : "計上不要を確認した"}
                    doneText="確認しました"
                    subject="法人税等"
                    readOnly={readOnly}
                  />
                )}
              </div>
            ) : mode === "open" ? (
              <Waiting>{WAIT_FOR_START}</Waiting>
            ) : undefined,
        };
      case "closing":
        if (balances) return { details: <ClosingBalances balances={balances} /> };
        if (mode === "open") {
          return { details: <Note>決算整理未着手</Note> };
        }
        return {
          details: (
            <>
              <Facts
                label="締めの影響"
                items={[
                  {
                    label: netIncome < 0n ? "当期純損失（円）" : "当期純利益（円）",
                    value: formatYenDisplay(netIncome < 0n ? -netIncome : netIncome),
                    strong: true,
                  },
                ]}
              />
            </>
          ),
          actions: canManageYear ? (
            <CloseYearButton
              fiscalYearId={year.id}
              no={year.no}
              netIncome={formatYenDisplay(netIncome < 0n ? -netIncome : netIncome)}
              isLoss={netIncome < 0n}
              warnings={[
                ...unfinished,
                ...checklist.closing.warnings,
                ...(bookChecks?.count
                  ? [
                      `未確認の点検 ${bookChecks.count} 件（合計 ${formatYenDisplay(bookChecks.amount)} 円）`,
                    ]
                  : []),
              ]}
            />
          ) : (
            <Waiting>管理者が締めます</Waiting>
          ),
        };
      case "documents":
        // 要対応 › 記録 shows unresolved evidence.
        return step.state === "done"
          ? {}
          : {
              actions: (
                <ButtonLink
                  href="/actions?category=record&source=document"
                  variant="secondary"
                  size="sm"
                >
                  証憑の要対応を開く
                </ButtonLink>
              ),
            };
      case "statements":
        // 未処理 of S5: the statements screen is where the lines are registered, transferred or ignored.
        return step.state === "done"
          ? {}
          : {
              actions: (
                <ButtonLink href="/actions?source=statement" variant="secondary" size="sm">
                  明細を片付ける
                </ButtonLink>
              ),
            };
      case "statements_report":
        // 決算書 (#15, 17-financial-statements §3): the statements and what is left in their 確認.
        return {
          actions: (
            <ButtonLink href={`/closing/statements?fy=${year.no}`} variant="secondary" size="sm">
              決算書を開く
            </ButtonLink>
          ),
        };
      case "approval":
        return {
          details: (
            <Note>
              計算書類を承認した日を記録します。株主が 1
              名の場合は、株主全員の書面による同意で決議を省略できます。
            </Note>
          ),
          actions: (
            <ButtonLink
              href={`/closing/statements?fy=${year.no}#settings`}
              variant="secondary"
              size="sm"
            >
              承認日を記録
            </ButtonLink>
          ),
        };
      case "export":
        // 書き出し (#15): 計算書類 (PDF), 財務諸表 CSV and the other files of the year.
        return {
          actions: (
            <div className="flex flex-wrap gap-2">
              <ButtonLink
                href={`/closing/statements?fy=${year.no}#exports`}
                variant="secondary"
                size="sm"
              >
                書き出す
              </ButtonLink>
              <ButtonLink href={`/settings/export/package?fy=${year.no}`} size="sm">
                受け渡しパッケージを作る
              </ButtonLink>
              {canManageYear ? (
                <ButtonLink href="/settings/users" size="sm">
                  閲覧の利用者を招く
                </ButtonLink>
              ) : null}
            </div>
          ),
        };
    }
  }

  return (
    <>
      <SectionTabs section="closing" current="year-end" year={year.no} />
      <PageHeader
        title={tab.label}
        meta={`第 ${year.no} 期 · ${FISCAL_YEAR_STATUS_LABELS[year.status]}`}
        actions={
          found.years.length > 1 ? <YearSelect years={found.years} current={year.no} /> : null
        }
      />
      {/* The period on a line of its own: next to the actions it wraps word by word at 320px. */}
      <p className="num -mt-3 mb-4 text-[13px] text-muted">
        {formatPeriod(year.startDate, year.endDate)}
      </p>
      <div id="year-state">
        <StateBand checklist={checklist} canManageYear={canManageYear} unfinished={unfinished} />
      </div>
      {!checklist.next && addDays(year.endDate, -30) <= checklist.today ? (
        <div className="mt-3">
          {canManageYear ? (
            <ButtonLink href="/settings/fiscal-years?next=1#create-next-year" size="sm">
              第 {year.no + 1} 期を作る
            </ButtonLink>
          ) : (
            <p className="text-sm">第 {year.no + 1} 期の作成を管理者に頼む</p>
          )}
        </div>
      ) : null}
      <ol aria-label={`第 ${year.no} 期の決算の項目`} className="mt-4">
        {checklist.steps.map((step) => {
          const parts = stepParts(step);
          return (
            <StepItem
              key={step.key}
              step={step}
              open={step.key === openKey}
              details={parts.details}
              actions={parts.actions}
              footer={commentsFor(step)}
            />
          );
        })}
      </ol>
      {checklist.adjustingEntries.length > 0 || mode === "closing" ? (
        <AdjustingEntries entries={checklist.adjustingEntries} readOnly={readOnly} />
      ) : null}
      <div id="filing-procedure" className="mt-5">
        <ButtonLink href={`/closing?tab=filing&year=${year.no}`} size="sm">
          申告を開く
        </ButtonLink>
      </div>
    </>
  );
}
