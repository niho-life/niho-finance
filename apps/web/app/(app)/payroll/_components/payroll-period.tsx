import {
  listBonusRuns,
  listPayrollRuns,
  pendingPayrollMonths,
  todayInJapan,
} from "@niho-finance/db";
import { displayDate, type CalendarDate } from "@niho-finance/ledger";
import { yearMonthOf, type YearMonth } from "@niho-finance/payroll";
import { ButtonLink } from "@/components/ui/button";
import { db } from "@/lib/data";
import { PayrollPeriodSelect } from "./payroll-period-select";

type Period = { month: YearMonth; paymentDate: CalendarDate; href: string };

export async function PayrollPeriod({ selected }: { selected: Period }) {
  const prisma = await db();
  const [runs, bonuses, pending] = await Promise.all([
    listPayrollRuns(prisma),
    listBonusRuns(prisma),
    pendingPayrollMonths(prisma, todayInJapan()),
  ]);
  const current = yearMonthOf(todayInJapan());
  const periods = new Map<YearMonth, Period>(
    runs.map(({ id, payMonth, paymentDate }) => [
      payMonth,
      { month: payMonth, href: `/payroll/runs/${id}`, paymentDate },
    ]),
  );
  if (!selected.href.startsWith("/payroll/bonus/")) periods.set(selected.month, selected);
  const monthly = Array.from(periods.values(), ({ href, month, paymentDate }) => ({
    href,
    month,
    label: `${month.replace("-", "/")} 支給 · 支払日 ${displayDate(paymentDate)}`,
  }));
  for (const { month } of pending) {
    if (!periods.has(month) && month !== current)
      monthly.push({
        href: `/payroll/runs/new?month=${month}`,
        month,
        label: `${month.replace("-", "/")} 支給 · 未確定`,
      });
  }
  if (!periods.has(current)) {
    monthly.push({
      href: `/payroll/runs/new?month=${current}`,
      month: current,
      label: `${current.replace("-", "/")} 支給`,
    });
  }
  const options = [
    ...monthly,
    ...bonuses.map(({ id, payMonth, title }) => ({
      href: `/payroll/bonus/${id}`,
      month: payMonth,
      label: `${payMonth.replace("-", "/")} ${title}`,
    })),
  ].sort((a, b) => b.month.localeCompare(a.month));

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <PayrollPeriodSelect selected={selected.href} options={options} />
      <ButtonLink href="/payroll#history" variant="ghost" size="sm">
        支給の履歴・納付
      </ButtonLink>
    </div>
  );
}
