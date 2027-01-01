import { loadAgingReport } from "@niho-finance/db";
import { AGING_BUCKET_LABELS, AGING_LABELS, type AgingPartner } from "@niho-finance/reports";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { authorize } from "@/lib/authz";
import { ReportsFrame } from "../_components/reports-frame";
import { NoFiscalYear } from "../_components/empty";
import { agingHref, agingQuery } from "../_lib/aging-query";
import { loadReports, reportHref, resolvePeriodOrNull } from "../_lib/query";

function value(item: string | string[] | undefined) {
  return Array.isArray(item) ? item[0] : item;
}

function Amount({ amount }: { amount: bigint }) {
  return amount === 0n ? null : <span className="num">{formatAmountDisplay(amount)}</span>;
}

export default async function AgingPage({ searchParams }: PageProps<"/reports/aging">) {
  await authorize("viewer", { registerFirstOwner: false });
  const [{ source, today, prisma }, raw] = await Promise.all([loadReports(), searchParams]);
  const { side, asOf } = agingQuery({ side: value(raw.side), asOf: value(raw.asOf) }, today);
  const key = value(raw.partner);
  const showUnknown = value(raw.unknown) === "1";
  const period = resolvePeriodOrNull(source, { from: asOf, to: asOf, period: "custom" }, asOf);
  if (!period) return <NoFiscalYear />;
  const report = await loadAgingReport(prisma, source, side, asOf);
  const selected =
    key === undefined ? null : (report.rows.find((row) => (row.id ?? "none") === key) ?? null);
  const isReceivable = side === "receivable";
  const ledger = (account: string, partner: string | null) =>
    reportHref(
      "ledger",
      { ...period, from: period.fiscalYear.startDate },
      { view: "aux", account, axis: "partner", partner: partner ?? "none" },
    );
  const details = (row: AgingPartner) => agingHref(side, asOf, row.id ?? "none");
  const dateLabel = isReceivable ? "最後の入金" : "最後の支払";

  return (
    <ReportsFrame
      tab="aging"
      source={source}
      period={period}
      conditions={false}
      exportable={false}
      leadingControls={
        <form method="get" action="/reports/aging" className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">
            債権・債務
            <select name="side" className="control" defaultValue={side}>
              <option value="receivable">{AGING_LABELS.receivable}</option>
              <option value="payable">{AGING_LABELS.payable}</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            基準日 <input name="asOf" type="date" className="control" defaultValue={asOf} />
          </label>
          <Button size="sm" type="submit">
            表示
          </Button>
        </form>
      }
    >
      <section
        aria-label="債権・債務の残高"
        className="grid grid-cols-3 gap-2 border-y border-border py-3"
      >
        {(
          [
            ["残高", report.total],
            ["期日超過", report.overdue],
            ["91日以上", report.oldest],
          ] as const
        ).map(([label, amount]) => (
          <div className="border-r border-border px-2 last:border-0" key={label}>
            <div className="text-xs text-muted">{label}</div>
            <div className="num font-bold">{formatAmountDisplay(amount)} 円</div>
          </div>
        ))}
      </section>
      {selected ? (
        <section className="mt-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto font-bold">{selected.name}の内訳</h2>
            <Link
              href={agingHref(side, asOf)}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              一覧へ戻る
            </Link>
            {selected.id ? (
              <a
                href={`/reports/aging/confirmation?${new URLSearchParams({ side, asOf, partner: selected.id })}`}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                残高確認書（PDF）
              </a>
            ) : null}
          </div>
          <ul className="mt-2 divide-y divide-border rounded-card border border-border">
            {selected.items.map((row) => (
              <li
                className="flex flex-wrap justify-between gap-3 px-3 py-2 text-sm"
                key={row.entryId}
              >
                <div>
                  <Link className="hit-target inline-block font-medium underline" href={row.href}>
                    {row.title}
                  </Link>
                  <div className="text-muted">
                    期日 {formatDate(row.dueDate)} ·{" "}
                    <Link
                      className="hit-target inline-block underline"
                      href={ledger(row.accountId, selected.id)}
                    >
                      補助元帳
                    </Link>
                  </div>
                </div>
                <Amount amount={row.amount} />
              </li>
            ))}
            {selected.unknown ? (
              <li className="flex justify-between gap-3 px-3 py-2 text-sm">
                <Link
                  className="hit-target inline-block underline"
                  href={agingHref(side, asOf, selected.id ?? "none", true)}
                >
                  期日の分からない残高の内訳を開く
                </Link>
                <Amount amount={selected.unknown} />
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
      {showUnknown ? (
        <section className="mt-4">
          <h2 className="font-bold">期日の分からない残高</h2>
          <ul className="mt-2 divide-y divide-border">
            {(selected ? [selected] : report.rows).flatMap((row) =>
              row.unknown === 0n
                ? []
                : row.unresolved.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                      <span>{formatDate(item.date)}</span>
                      <Link
                        className="hit-target mr-auto underline"
                        href={item.href ?? `/entries/${item.entryId}`}
                      >
                        {item.description}
                      </Link>
                      <Link
                        className="hit-target inline-block underline"
                        href={ledger(item.accountId, row.id)}
                      >
                        補助元帳
                      </Link>
                      <Amount amount={item.amount} />
                    </li>
                  )),
            )}
          </ul>
          {report.accounts.length ? (
            <nav aria-label="残高の帳簿" className="mt-2 flex flex-wrap gap-3 text-sm">
              {report.accounts.map(({ id, name }) => (
                <Link
                  key={id}
                  className="hit-target inline-block underline"
                  href={reportHref(
                    "ledger",
                    { ...period, from: period.fiscalYear.startDate },
                    { view: "aux", account: id, axis: "partner" },
                  )}
                >
                  {name}の補助元帳
                </Link>
              ))}
            </nav>
          ) : null}
        </section>
      ) : null}
      {report.rows.length ? (
        <div className="mt-4 overflow-x-auto rounded-card border border-border">
          <table className="w-full min-w-[58rem] text-sm">
            <thead className="bg-surface-2">
              <tr>
                <th scope="col" className="sticky left-0 bg-surface-2 px-3 py-2 text-left">
                  取引先
                </th>
                {["残高", "期日超過", ...AGING_BUCKET_LABELS, "期日不明", dateLabel].map(
                  (label) => (
                    <th scope="col" className="whitespace-nowrap px-2 py-2 text-right" key={label}>
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => (
                <tr key={row.id ?? "none"} className="border-t border-border">
                  <th
                    scope="row"
                    className="sticky left-0 bg-surface px-3 py-2 text-left font-medium"
                  >
                    <Link className="hit-target inline-block underline" href={details(row)}>
                      {row.name}
                    </Link>
                  </th>
                  {[row.total, row.overdue, ...row.buckets, row.unknown].map((amount, i) => (
                    <td key={i} className="px-2 text-right">
                      <Amount amount={amount} />
                    </td>
                  ))}
                  <td className="whitespace-nowrap px-2 text-right">
                    {row.lastPayment ? formatDate(row.lastPayment) : ""}
                  </td>
                </tr>
              ))}
            </tbody>
            {report.rows.some(({ unknown }) => unknown !== 0n) ? (
              <tfoot>
                <tr className="border-t border-border">
                  <th className="px-3 py-2 text-left" colSpan={8}>
                    <Link
                      className="hit-target inline-block underline"
                      href={agingHref(side, asOf, undefined, true)}
                    >
                      期日の分からない残高の内訳を開く
                    </Link>
                  </th>
                  <td className="px-2 text-right">
                    <Amount amount={report.unknown} />
                  </td>
                  <td />
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      ) : (
        <EmptyState
          title={isReceivable ? "売掛金の残高はありません" : "買掛金の残高はありません"}
          action={
            <Link
              href={isReceivable ? "/sales?queue=receivable" : "/expenses?queue=payables"}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {isReceivable ? "売上・請求へ" : "経費・支払へ"}
            </Link>
          }
        />
      )}
      <p className="mt-3 text-xs text-muted">
        期日は請求書の期日、取引先の支払条件、発生日の順で決めます。
      </p>
    </ReportsFrame>
  );
}
