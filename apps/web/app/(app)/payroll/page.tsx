import { requirePageRole } from "@/lib/authz";
import { listPayrollRuns, todayInJapan } from "@niho-finance/db";
import { yearMonthLabel, yearMonthOf } from "@niho-finance/payroll";
import { ButtonLink } from "@/components/ui/button";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { PayrollHeader } from "./_components/payroll-header";
import { PayrollHistory } from "./_components/payroll-history";

export const metadata = { title: "給与" };

export default async function PayrollPage() {
  await requirePageRole("accountant");
  const month = yearMonthOf(todayInJapan());
  const runs = await listPayrollRuns(await db());
  const current = runs.find(({ payMonth }) => payMonth === month);
  return (
    <>
      <PayrollHeader title="給与" section="monthly" />
      <section
        aria-labelledby="current-payroll"
        className="mb-7 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4"
      >
        <div>
          <h2 id="current-payroll" className="font-extrabold">
            今月の支給
          </h2>
          <p className="text-sm text-muted">
            {yearMonthLabel(month)} ·{" "}
            {current ? `確定済み · 支払日 ${formatDate(current.paymentDate)}` : "未確定"}
          </p>
        </div>
        <ButtonLink
          href={current ? `/payroll/runs/${current.id}` : `/payroll/runs/new?month=${month}`}
          variant={current ? "secondary" : "primary"}
          size="sm"
        >
          {current ? "支給を確認" : "支給を計算"}
        </ButtonLink>
      </section>
      <PayrollHistory runs={runs} />
    </>
  );
}
