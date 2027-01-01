import { BooksLink } from "@/components/app-shell/books-context";
import { listServiceContracts, loadReportSource, todayInJapan } from "@niho-finance/db";
import { payrollVisibility } from "@/lib/authz";
import type { CalendarDate, Money } from "@niho-finance/ledger";
import {
  buildPartnerSummary,
  type PartnerBalances,
  type ReportFiscalYear,
  type ReportPeriod,
} from "@niho-finance/reports";
import Link from "next/link";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db } from "@/lib/data";
import type { PartnerBookProps } from "@/features/types";
import { formatAmountDisplay, formatDate, formatPeriod } from "@/lib/format";
import { reportHref } from "../../../reports/_lib/query";

const COLUMNS = { columns: "minmax(0,1fr) 10rem", mobileColumns: "minmax(0,1fr) 8rem" };

function yearPeriod(fiscalYear: ReportFiscalYear): ReportPeriod {
  return {
    fiscalYear,
    preset: "year",
    from: fiscalYear.startDate,
    to: fiscalYear.endDate,
    segmentId: null,
  };
}

/** The year's start through today (inside the year): the ledger then ends on today's balance. */
function balancePeriod(fiscalYear: ReportFiscalYear, today: CalendarDate): ReportPeriod {
  const to =
    today < fiscalYear.startDate
      ? fiscalYear.startDate
      : today > fiscalYear.endDate
        ? fiscalYear.endDate
        : today;
  return { fiscalYear, preset: "custom", from: fiscalYear.startDate, to, segmentId: null };
}

function Amount({ value, href }: { value: Money; href?: string | null }) {
  return href ? (
    <Link href={href} className="underline-offset-4 hover:underline" prefetch={false}>
      {formatAmountDisplay(value)}
    </Link>
  ) : (
    formatAmountDisplay(value)
  );
}

export async function partnerBookDetails({ id, aliases: merged }: PartnerBookProps) {
  const prisma = await db();
  const [source, contracts] = await Promise.all([
    loadReportSource(prisma, await payrollVisibility()),
    listServiceContracts(prisma, id),
  ]);
  const today = todayInJapan();
  const aliases = new Set(merged.map((alias) => alias.id));
  const partnerSource = aliases.size
    ? {
        ...source,
        entries: source.entries.map((entry) => ({
          ...entry,
          lines: entry.lines.map((line) =>
            line.partnerId && aliases.has(line.partnerId) ? { ...line, partnerId: id } : line,
          ),
        })),
      }
    : source;
  const summary = buildPartnerSummary(partnerSource, id, { today });
  const fiscalYear = summary.fiscalYear;

  const year = fiscalYear ? yearPeriod(fiscalYear) : null;
  const balances = fiscalYear ? balancePeriod(fiscalYear, today) : null;
  const sideHref = (side: "revenue" | "expense") =>
    year && !aliases.size
      ? reportHref("breakdown", year, { axis: "account", side, partner: id })
      : null;

  const balanceRows = (label: string, value: PartnerBalances) => [
    <TableRow key={label} {...COLUMNS} className="font-bold">
      <Td>{label}</Td>
      <Td align="right">{formatAmountDisplay(value.total)}</Td>
    </TableRow>,
    ...value.rows.map((row) => (
      <TableRow key={`${label}:${row.account.id}`} {...COLUMNS}>
        <Td className="truncate pl-4 text-[13px] text-muted">
          {row.account.code} {row.account.name}
        </Td>
        <Td align="right">
          <Amount
            value={row.balance}
            href={
              balances && !aliases.size
                ? reportHref("ledger", balances, { account: row.account.id, partner: id })
                : null
            }
          />
        </Td>
      </TableRow>
    )),
  ];

  return {
    before: (
      <>
        {merged.length ? (
          <section className="mb-6" aria-labelledby="partner-aliases">
            <h2 id="partner-aliases" className="mb-1 font-bold">
              別名
            </h2>
            <ul className="grid gap-1 text-sm">
              {merged.map((alias) => (
                <li key={alias.id}>
                  <BooksLink
                    className="underline underline-offset-4"
                    href={`/entries?partner=${alias.id}`}
                  >
                    {alias.name} の仕訳を見る
                  </BooksLink>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {contracts.length ? (
          <section className="mb-6">
            <h2 className="mb-1 font-bold">業務委託の契約</h2>
            <ul className="grid gap-1 text-sm">
              {contracts.map((contract) => (
                <li key={contract.id}>
                  <Link
                    href={`/payables/contracts/${contract.id}`}
                    className="break-words underline underline-offset-4"
                  >
                    {contract.work}（{formatPeriod(contract.startsOn, contract.endsOn)}）
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </>
    ),
    after: (
      <>
        <section aria-labelledby="partner-year" className="max-w-xl">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="partner-year" className="text-[15px] font-extrabold">
              {fiscalYear ? `第${fiscalYear.no}期` : "今期"}
            </h2>
            {fiscalYear ? (
              <span className="text-[12px] text-muted">
                {formatPeriod(fiscalYear.startDate, fiscalYear.endDate)}
              </span>
            ) : null}
          </div>
          <Link
            href={`/reports/aging?${new URLSearchParams({ partner: id })}`}
            className="hit-target mb-2 inline-block text-[13px] font-bold underline"
          >
            取引先ごとの残高を見る
          </Link>
          <Table label="今期の収益・費用・未入金・未払">
            <TableHead {...COLUMNS}>
              <Th>項目</Th>
              <Th align="right">金額（円）</Th>
            </TableHead>
            <TableRow {...COLUMNS}>
              <Td>収益</Td>
              <Td align="right">
                <Amount value={summary.revenue} href={sideHref("revenue")} />
              </Td>
            </TableRow>
            <TableRow {...COLUMNS}>
              <Td>費用</Td>
              <Td align="right">
                <Amount value={summary.expense} href={sideHref("expense")} />
              </Td>
            </TableRow>
            {balanceRows(`未入金（${formatDate(today)} 時点）`, summary.receivables)}
            {balanceRows(`未払（${formatDate(today)} 時点）`, summary.payables)}
          </Table>
        </section>
      </>
    ),
  };
}
