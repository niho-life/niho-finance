import { BooksLink } from "@/components/app-shell/books-context";
import {
  type listPayrollRuns,
  listPayrollSchedule,
  listWallets,
  todayInJapan,
} from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";
import { yearMonthLabel } from "@niho-finance/payroll";
import Link from "next/link";
import { Section } from "./section";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db, loadCompanyFeatures } from "@/lib/data";
import { entryNo, formatDateTime, formatYenDisplay, walletLabel } from "@/lib/format";
import { ScheduleTable } from "./schedule-table";
import { toScheduleRowView } from "../_lib/views";

function historyColumns(books: boolean) {
  return {
    columns:
      "minmax(0,1.1fr) 96px 56px minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)" +
      (books ? " minmax(0,1.1fr)" : ""),
    mobileColumns: "minmax(0,1fr) auto",
  };
}

export async function PayrollHistory({
  runs,
}: {
  runs: Awaited<ReturnType<typeof listPayrollRuns>>;
}) {
  const { books } = await loadCompanyFeatures();
  const prisma = await db();
  const today = todayInJapan();
  const [schedule, wallets, monthlySources, bonusSources] = await Promise.all([
    listPayrollSchedule(prisma),
    listWallets(prisma),
    prisma.payrollRun.findMany({
      select: { payMonth: true, payFromWalletId: true },
    }),
    prisma.payrollBonusRun.findMany({
      select: { payMonth: true, payFromWalletId: true },
    }),
  ]);
  const sourcesByMonth = [
    ...monthlySources.map((row) => ({ kind: "monthly" as const, ...row })),
    ...bonusSources.map((row) => ({ kind: "bonus" as const, ...row })),
  ];
  const scheduleViews = schedule.map((row) => {
    const defaultWalletId =
      [
        ...row.payMonths.map((payMonth) => ({
          payMonth,
          walletId: sourcesByMonth.find(
            (source) => source.kind === "monthly" && source.payMonth === payMonth,
          )?.payFromWalletId,
        })),
        ...row.bonusMonths.map((payMonth) => ({
          payMonth,
          walletId: sourcesByMonth.find(
            (source) => source.kind === "bonus" && source.payMonth === payMonth,
          )?.payFromWalletId,
        })),
      ]
        .flatMap((source) => (source.walletId ? [source] : []))
        .sort((a, b) => b.payMonth.localeCompare(a.payMonth))[0]?.walletId ?? null;
    return toScheduleRowView(row, formatDateTime, defaultWalletId);
  });

  return (
    <div className="flex flex-col gap-8">
      <Section id="history" title="支給の履歴">
        {runs.length === 0 ? (
          <p className="rounded-card border border-dashed border-border-2 bg-surface px-5 py-6 text-[14px]">
            確定した支給はありません
          </p>
        ) : (
          <Table label="支給の履歴">
            <TableHead {...historyColumns(books)}>
              <Th>支給月</Th>
              <Th sm="hide">支払日</Th>
              <Th sm="hide">人数</Th>
              <Th align="right" sm="hide">
                総支給（円）
              </Th>
              <Th align="right" sm="hide">
                控除計（円）
              </Th>
              <Th align="right">差引支給（円）</Th>
              {books && <Th sm="hide">仕訳</Th>}
            </TableHead>
            {runs.map((run) => (
              <TableRow key={run.id} {...historyColumns(books)}>
                <Td className="font-bold">
                  <Link
                    href={`/payroll/runs/${run.id}`}
                    className="underline-offset-4 hover:underline"
                  >
                    {yearMonthLabel(run.payMonth)}
                  </Link>
                  <span className="block text-[12px] font-normal text-muted md:hidden">
                    支払日 <span className="num">{displayDate(run.paymentDate)}</span> ·{" "}
                    {run.totals.headcount} 人
                  </span>
                </Td>
                <Td sm="hide" className="num text-[13px]">
                  {displayDate(run.paymentDate)}
                </Td>
                <Td sm="hide" className="num text-[13px]">
                  {run.totals.headcount} 人
                </Td>
                <Td align="right" sm="hide">
                  {formatYenDisplay(run.totals.grossPay)}
                </Td>
                <Td align="right" sm="hide">
                  {formatYenDisplay(run.totals.totalDeductions)}
                </Td>
                <Td align="right" className="font-bold">
                  {formatYenDisplay(run.totals.netPay)}
                </Td>
                {books && (
                  <Td sm="hide" className="text-[13px]">
                    {[run.payEntry, run.employerEntry]
                      .filter((entry) => entry !== null)
                      .map((entry, index) => (
                        <span key={entry.id}>
                          {index > 0 ? " · " : null}
                          <BooksLink
                            href={`/entries/${entry.id}`}
                            className="num font-bold underline underline-offset-4"
                          >
                            {entryNo(entry.no)}
                          </BooksLink>
                        </span>
                      ))}
                  </Td>
                )}
              </TableRow>
            ))}
          </Table>
        )}
      </Section>

      <Section id="payments" title="納付の予定">
        <Link
          className="self-start text-sm font-semibold underline underline-offset-4"
          href="/payroll/withholding"
        >
          源泉所得税の納付書
        </Link>
        <ScheduleTable
          rows={scheduleViews}
          wallets={wallets
            .filter((wallet) => wallet.isActive)
            .map((wallet) => ({ value: wallet.id, label: walletLabel(wallet) }))}
          today={today}
        />
      </Section>
    </div>
  );
}
