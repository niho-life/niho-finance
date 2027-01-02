import {
  buildCashbook,
  buildSubsidiaryLedger,
  cashbookWallets,
  chooseCashbookWallet,
  NONE_KEY,
  SUBSIDIARY_AXES,
  SUBSIDIARY_AXIS_LABELS,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { entryHref } from "../_lib/links";
import { reportHref, type ReportParams } from "../_lib/query";
import { AutoSubmitSelect } from "./auto-submit-select";
import { CashbookWallet } from "./cashbook-wallet";
import { ReportFilters } from "./report-filters";
import { ReportsFrame } from "./reports-frame";

export function LedgerViewTabs({
  view,
  period,
  account,
}: {
  view: ReportParams["ledgerView"];
  period: ReportPeriod;
  account: string | null;
}) {
  return (
    <nav aria-label="元帳の種類" className="mb-4 flex flex-wrap gap-2">
      {(
        [
          { key: "general", title: "総勘定元帳" },
          { key: "cash", title: "出納帳" },
          { key: "aux", title: "補助元帳" },
        ] as const
      ).map(({ key, title }) => (
        <Link
          key={key}
          href={reportHref("ledger", period, { view: key === "general" ? null : key, account })}
          aria-current={view === key ? "page" : undefined}
          className={buttonClass({ variant: key === view ? "primary" : "secondary", size: "sm" })}
        >
          {title}
        </Link>
      ))}
    </nav>
  );
}

export function GeneralLedgerFilters({
  source,
  params,
}: {
  source: ReportSource;
  params: ReportParams;
}) {
  return (
    <ReportFilters values={{ partner: params.partner, tag: params.tag }}>
      <label className="grid gap-1">
        取引先
        <select name="partner" className="control" defaultValue={params.partner ?? ""}>
          <option value="">すべて</option>
          <option value={NONE_KEY}>取引先なし</option>
          {source.partners.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        タグ
        <select name="tag" className="control" defaultValue={params.tag ?? ""}>
          <option value="">すべて</option>
          <option value={NONE_KEY}>タグなし</option>
          {source.memoTags.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    </ReportFilters>
  );
}

function Yen({ amount }: { amount: bigint }) {
  return <span className="num">{formatAmountDisplay(amount)}</span>;
}

export function CashbookView({
  source,
  period,
  params,
}: {
  source: ReportSource;
  period: ReportPeriod;
  params: ReportParams;
}) {
  const wallet = chooseCashbookWallet(source, params.wallet);
  const report = wallet ? buildCashbook(source, period, wallet) : null;
  const kept = { view: "cash", wallet: wallet?.id ?? null };
  const href = reportHref("ledger", period, kept);
  const openLabel =
    period.preset === "month" || period.preset === "last-month" ? "前月繰越" : "開始残高";
  const closeLabel =
    period.preset === "month" || period.preset === "last-month" ? "次月繰越" : "終了残高";
  return (
    <ReportsFrame
      tab="ledger"
      source={source}
      period={period}
      hidden={{ view: "cash" }}
      linkParams={kept}
      exportParams={kept}
      exportable={report !== null}
      segmentSwitch={false}
      controls={
        wallet ? (
          <CashbookWallet
            key={wallet.id}
            selected={wallet.id}
            remember={params.wallet === null}
            options={cashbookWallets(source).map(({ id, name }) => ({ id, name }))}
            urls={Object.fromEntries(
              cashbookWallets(source).map(({ id }) => [
                id,
                reportHref("ledger", period, { view: "cash", wallet: id }),
              ]),
            )}
          />
        ) : null
      }
    >
      <LedgerViewTabs view="cash" period={period} account={params.account} />
      {!report ? (
        <EmptyState title="出納帳に表示できる現預金の口座がありません" />
      ) : (
        <>
          <h2 className="mb-2 text-lg font-bold">{report.wallet.name}の出納帳</h2>
          <div className="rounded-card border border-border bg-surface">
            <div className="flex justify-between border-b border-border px-4 py-3 font-bold">
              <span>{openLabel}</span>
              <Yen amount={report.opening} />
            </div>
            {!report.rows.length ? (
              <p className="px-4 py-3 text-sm text-muted">
                {period.preset === "month" || period.preset === "last-month"
                  ? "この月の入出金はありません"
                  : "この期間の入出金はありません"}
              </p>
            ) : (
              <>
                <table className="hidden w-full text-left text-sm md:table">
                  <thead className="bg-surface-2">
                    <tr>
                      {["日付", "摘要", "相手科目", "取引先", "入金", "出金", "残高", "証憑"].map(
                        (title, i) => (
                          <th
                            key={title}
                            scope="col"
                            className={`px-3 py-2 ${i >= 4 && i <= 6 ? "text-right" : ""}`}
                          >
                            {title}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((row) => (
                      <tr key={`${row.entryId}:${row.lineNo}`} className="border-t border-border">
                        <td className="px-3 py-2">{formatDate(row.entryDate)}</td>
                        <td>
                          <Link
                            className="hit-target inline-block underline"
                            href={entryHref(row.entryId, href)}
                          >
                            {row.description}
                          </Link>
                        </td>
                        <td>{row.counterpart}</td>
                        <td>{row.partnerName ?? "—"}</td>
                        <td className="px-3 text-right">
                          {row.debit ? <Yen amount={row.debit} /> : null}
                        </td>
                        <td className="px-3 text-right">
                          {row.credit ? <Yen amount={row.credit} /> : null}
                        </td>
                        <td className="px-3 text-right">
                          <Yen amount={row.balance} />
                        </td>
                        <td className="px-3">
                          {row.evidence === "なし" ? (
                            <Link
                              className="hit-target inline-block text-warn underline"
                              href={entryHref(row.entryId, href)}
                            >
                              なし
                            </Link>
                          ) : (
                            <span className={row.evidence === "不要" ? "text-muted" : ""}>
                              {row.evidence}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="divide-y divide-border md:hidden">
                  {report.rows.map((row) => (
                    <details className="px-4 py-2 text-sm" key={`${row.entryId}:${row.lineNo}`}>
                      <summary className="cursor-pointer">
                        <span className="ml-1">
                          {formatDate(row.entryDate)} · {row.description}
                        </span>
                        <span className="mt-1 flex justify-between">
                          <span>
                            {row.debit ? "入金" : "出金"} <Yen amount={row.debit || row.credit} />
                          </span>
                          <span>
                            残高 <Yen amount={row.balance} />
                          </span>
                        </span>
                      </summary>
                      <p className="py-2 text-muted">
                        {row.counterpart}
                        {row.partnerName ? ` · ${row.partnerName}` : ""}
                      </p>
                      <Link
                        className="hit-target inline-block underline"
                        href={entryHref(row.entryId, href)}
                      >
                        {row.evidence === "なし"
                          ? "証憑なし・取引を開く"
                          : `証憑 ${row.evidence}・取引を開く`}
                      </Link>
                    </details>
                  ))}
                </div>
              </>
            )}
            <div className="flex justify-between border-t border-border px-4 py-3 font-bold">
              <span>{closeLabel}</span>
              <Yen amount={report.closing} />
            </div>
          </div>
        </>
      )}
    </ReportsFrame>
  );
}

export function SubsidiaryLedgerView({
  source,
  period,
  params,
}: {
  source: ReportSource;
  period: ReportPeriod;
  params: ReportParams;
}) {
  const { account, subsidiaryAxis: axis } = params;
  const kept = { view: "aux", account, axis };
  const report = account
    ? buildSubsidiaryLedger(source, period, { accountId: account }, axis)
    : null;
  return (
    <ReportsFrame
      tab="ledger"
      source={source}
      period={period}
      hidden={{ view: "aux" }}
      linkParams={kept}
      exportParams={kept}
      exportable={Boolean(report?.rows.length)}
      controls={
        <>
          <AutoSubmitSelect name="account" aria-label="科目" defaultValue={account ?? ""}>
            <option value="">科目を選ぶ</option>
            {source.accounts.map(({ id, code, name }) => (
              <option key={id} value={id}>
                {code} {name}
              </option>
            ))}
          </AutoSubmitSelect>
          <AutoSubmitSelect name="axis" aria-label="内訳" defaultValue={axis}>
            {SUBSIDIARY_AXES.map((key) => (
              <option key={key} value={key}>
                {SUBSIDIARY_AXIS_LABELS[key]}
              </option>
            ))}
          </AutoSubmitSelect>
        </>
      }
    >
      <LedgerViewTabs view="aux" period={period} account={account} />
      {!report?.rows.length ? (
        <EmptyState
          title={
            report ? "この期間にこの科目の残高・増減はありません" : "補助元帳の科目を選んでください"
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-card border border-border">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="bg-surface-2">
              <tr>
                <th scope="col" className="px-3 py-2 text-left">
                  {SUBSIDIARY_AXIS_LABELS[axis]}
                </th>
                {["繰越", "借方", "貸方", "期末残高"].map((label) => (
                  <th key={label} scope="col" className="px-3 py-2 text-right">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => {
                const extra =
                  axis === "partner"
                    ? { partner: row.key }
                    : axis === "tag"
                      ? { tagSet: row.key }
                      : {
                          segment: row.key === NONE_KEY ? null : row.key,
                          segmentMissing: row.key === NONE_KEY ? "1" : null,
                        };
                return (
                  <tr key={row.key} className="border-t border-border">
                    <th className="px-3 py-2 text-left font-normal">
                      <Link
                        href={reportHref("ledger", period, { account, ...extra })}
                        className="hit-target inline-block underline"
                      >
                        {row.name}
                      </Link>
                    </th>
                    {[row.opening, row.debit, row.credit, row.closing].map((amount, i) => (
                      <td key={i} className="px-3 text-right">
                        <Yen amount={amount} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </ReportsFrame>
  );
}
