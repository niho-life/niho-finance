import { listPayrollRuns, listPayrollSchedule, listWallets, todayInJapan } from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";
import { yearMonthLabel } from "@niho-finance/payroll";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db } from "@/lib/data";
import { entryNo, formatDateTime, formatYenDisplay, walletLabel } from "@/lib/format";
import { PayrollHeader } from "../_components/payroll-header";
import { ScheduleTable } from "../_components/schedule-table";
import { toScheduleRowView } from "../_lib/views";

export const metadata: Metadata = { title: "支給の履歴・納付" };

const HISTORY_COLUMNS = {
  columns: "minmax(0,1.1fr) 96px 56px minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.1fr)",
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

export default async function PayrollHistoryPage() {
  const prisma = await db();
  const today = todayInJapan();
  const [runs, schedule, wallets] = await Promise.all([
    listPayrollRuns(prisma),
    listPayrollSchedule(prisma),
    listWallets(prisma),
  ]);

  return (
    <>
      <PayrollHeader
        title="支給の履歴・納付"
        section="monthly"
        back={{ href: "/payroll", label: "給与 › 毎月" }}
      />
      <div className="flex flex-col gap-8">
        <Section title="支給の履歴">
          {runs.length === 0 ? (
            <p className="rounded-card border border-dashed border-border-2 bg-surface px-5 py-6 text-[14px]">
              確定した支給はまだありません。今月の支給を計算して確定すると、ここに並びます。
            </p>
          ) : (
            <Table label="支給の履歴">
              <TableHead {...HISTORY_COLUMNS}>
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
                <Th sm="hide">仕訳</Th>
              </TableHead>
              {runs.map((run) => (
                <TableRow key={run.id} {...HISTORY_COLUMNS}>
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
                  <Td sm="hide" className="text-[13px]">
                    {[run.payEntry, run.employerEntry]
                      .filter((entry) => entry !== null)
                      .map((entry, index) => (
                        <span key={entry.id}>
                          {index > 0 ? " · " : null}
                          <Link
                            href={`/entries/${entry.id}`}
                            className="num font-bold underline underline-offset-4"
                          >
                            {entryNo(entry.no)}
                          </Link>
                        </span>
                      ))}
                  </Td>
                </TableRow>
              ))}
            </Table>
          )}
        </Section>

        <Section title="納付の予定">
          <ScheduleTable
            rows={schedule.map((row) => toScheduleRowView(row, formatDateTime))}
            wallets={wallets
              .filter((wallet) => wallet.isActive)
              .map((wallet) => ({ value: wallet.id, label: walletLabel(wallet) }))}
            today={today}
          />
        </Section>
      </div>
    </>
  );
}
