import {
  fromDbDate,
  loadWithholdingSlipValues,
  todayInJapan,
  withholdingSlipValueFromRuleKey,
} from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";
import {
  WITHHOLDING_SLIP_LABELS,
  withholdingSlipPeriod,
  withholdingSlot,
  yearMonthOf,
  yearMonthLabel,
} from "@niho-finance/payroll";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";
import { PayrollHeader } from "../_components/payroll-header";

type Result = NonNullable<Awaited<ReturnType<typeof loadWithholdingSlipValues>>>;
type Row = Result["rows"][number];
const columns = { columns: "minmax(0,1.6fr) minmax(0,1.2fr) 72px minmax(0,1fr) minmax(0,1fr)" };
const yen = (value: bigint) => formatYenDisplay(value) + " 円";

function FormTable({
  title,
  rows,
  total,
  notes,
}: {
  title: string;
  rows: Row[];
  total: bigint;
  notes?: React.ReactNode;
}) {
  return (
    <section className="grid gap-3">
      <h2 className="font-bold">{title}</h2>
      <Table label={title}>
        <TableHead {...columns}>
          <Th>区分</Th>
          <Th>支払年月日</Th>
          <Th align="right">人員</Th>
          <Th align="right">支給額（円）</Th>
          <Th align="right">税額（円）</Th>
        </TableHead>
        {rows.map((row) => (
          <TableRow key={row.kind} {...columns}>
            <Td sm="full" className="font-semibold">
              {WITHHOLDING_SLIP_LABELS[row.kind]}
            </Td>
            <Td label="支払年月日" className="num">
              {row.first && row.first !== row.last ? `${displayDate(row.first)} ～ ` : ""}
              {row.last ? displayDate(row.last) : "—"}
            </Td>
            <Td align="right" label="人員">
              {row.headcount.toLocaleString("ja-JP")}
            </Td>
            <Td align="right" label="支給額">
              {formatYenDisplay(row.pay)}
            </Td>
            <Td align="right" label="税額">
              {formatYenDisplay(row.tax)}
            </Td>
          </TableRow>
        ))}
      </Table>
      {notes}
      <dl className="flex justify-between rounded-card border border-border bg-surface px-4 py-3 font-semibold">
        <dt>本税・合計額</dt>
        <dd>{yen(total)}</dd>
      </dl>
    </section>
  );
}

export default async function WithholdingSlipPage({
  searchParams,
}: PageProps<"/payroll/withholding">) {
  await requirePageRole("accountant");
  await authorize("accountant", { registerFirstOwner: false });
  const query = await searchParams;
  const prisma = await db();
  const recent = await prisma.payrollRun.findFirst({
    orderBy: { payMonth: "desc" },
    select: { paymentDate: true, withholdingSpecialDue: true },
  });
  const selected = typeof query.month === "string" ? withholdingSlipPeriod(query.month) : null;
  const month = selected && !selected.special ? selected.from : null;
  const fallback = yearMonthOf(recent ? fromDbDate(recent.paymentDate) : todayInJapan());
  const defaultPeriod =
    withholdingSlipValueFromRuleKey(
      withholdingSlot(
        month ?? fallback,
        month ? query.mode === "special" : (recent?.withholdingSpecialDue ?? false),
      ).ruleKey,
    ) ?? fallback;
  const value = month
    ? defaultPeriod
    : typeof query.period === "string"
      ? query.period
      : defaultPeriod;
  const data = await loadWithholdingSlipValues(prisma, value);
  return (
    <>
      <PayrollHeader
        section="monthly"
        title="源泉所得税の納付書"
        back={{ href: "/payroll", label: "毎月" }}
        actions={
          data?.hasPayments ? (
            <ButtonLink size="sm" href={`/payroll/withholding/csv?period=${value}`}>
              CSV を書き出す
            </ButtonLink>
          ) : undefined
        }
      />
      <form method="get" className="mb-5 flex flex-wrap items-end gap-2">
        <label className="text-sm font-semibold">
          支払月{" "}
          <Input type="month" name="month" defaultValue={data?.period.from ?? fallback} required />
        </label>
        <label className="text-sm font-semibold">
          様式{" "}
          <Select name="mode" defaultValue={data?.period.special ? "special" : "monthly"}>
            <option value="monthly">一般（毎月）</option>
            <option value="special">納期の特例</option>
          </Select>
        </label>
        <Button size="sm" type="submit">
          表示する
        </Button>
      </form>
      {data?.hasPayments ? (
        <div className="grid gap-6">
          <div className="flex flex-wrap gap-3 border-b border-border pb-3 text-sm">
            <span>
              納期等の区分 {yearMonthLabel(data.period.from)}
              {data.period.special ? ` ～ ${yearMonthLabel(data.period.to)}` : ""}
            </span>
            <span className="text-muted">納付期限 {displayDate(data.date)}</span>
          </div>
          <FormTable
            title="給与所得・退職所得等の所得税徴収高計算書"
            rows={data.rows}
            total={data.totals.taxDue}
            notes={
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  年末調整による不足税額 <strong>{yen(data.totals.shortage)}</strong>
                </div>
                <div>
                  年末調整による超過税額（当期に充当） <strong>{yen(data.totals.applied)}</strong>
                </div>
                {data.totals.excess > 0n ? (
                  <div>
                    当期の還付額 <strong>{yen(data.totals.excess)}</strong>
                  </div>
                ) : null}
                {data.carry > 0n ? (
                  <div>
                    翌期に繰り越す還付額 <strong>{yen(data.carry)}</strong>
                  </div>
                ) : null}
                {data.judicial.headcount ? (
                  <div className="sm:col-span-2">
                    摘要 （司） {data.judicial.headcount} 人・支給額 {yen(data.judicial.pay)}・税額{" "}
                    {yen(data.judicial.tax)}
                  </div>
                ) : null}
                {data.rows.some((row) => row.kind === "salary" && row.pay !== row.gross) ? (
                  <div className="text-muted sm:col-span-2">
                    給与一覧の総支給額{" "}
                    {yen(data.rows.find((row) => row.kind === "salary")?.gross ?? 0n)}
                    。納付書の支給額は非課税分を除いた額です。
                  </div>
                ) : null}
                {data.confirmCashDate ? (
                  <div className="text-muted sm:col-span-2">
                    未払金で登録した給与・賞与は、実際の支払日を確認して転記してください。
                  </div>
                ) : null}
                {data.confirmOfficerDate ? (
                  <div className="text-muted sm:col-span-2">
                    役員賞与の支払確定日は、支払を決定した記録で確認してください。
                  </div>
                ) : null}
              </dl>
            }
          />
          {data.other.headcount ? (
            <FormTable
              title="報酬・料金等の所得税徴収高計算書"
              rows={[data.other]}
              total={data.other.tax}
            />
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-muted">この期間に集計する支払はありません</p>
      )}
    </>
  );
}
