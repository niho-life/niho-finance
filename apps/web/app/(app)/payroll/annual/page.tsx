import { requirePageRole } from "@/lib/authz";
import {
  fromDbDate,
  loadLaborRenewal,
  loadYearEnd,
  loadPayrollFilings,
  listBonusRuns,
  listYearEndSubmissions,
  pendingPriorYearEnd,
  loadResidentTaxYear,
  taxYearForDate,
  todayInJapan,
} from "@niho-finance/db";
import { dateParts } from "@niho-finance/ledger";
import {
  PayrollTableMissingError,
  annualReportDueDate,
  laborDueDates,
} from "@niho-finance/payroll";
import Link from "next/link";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { PayrollHeader } from "../_components/payroll-header";

export const metadata = { title: "給与の年次" };

const COLUMNS = {
  columns: "minmax(0,1.5fr) minmax(0,1fr) 8rem",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};

export default async function PayrollAnnualPage() {
  await requirePageRole("payroll");
  const today = todayInJapan();
  const { year, month } = dateParts(today);
  const statementsYear = month <= 3 ? year - 1 : year;
  const residentYear = taxYearForDate(new Date()) + (month === 5 ? 1 : 0);
  const prisma = await db();
  const priorPending = await pendingPriorYearEnd(prisma, year);
  const adjustmentYear = priorPending ? year - 1 : year;
  const [requests, features, filings, bonuses, residentYearData, deadlines] = await Promise.all([
    listYearEndSubmissions(prisma, adjustmentYear),
    loadCompanyFeatures(),
    loadPayrollFilings(prisma, year),
    listBonusRuns(prisma),
    loadResidentTaxYear(prisma, residentYear),
    prisma.calendarItem.findMany({
      where: {
        OR: [
          { ruleKey: { startsWith: "payroll.bonus_report." }, completedAt: null },
          { ruleKey: "annual.withholding-special-jul" },
          { ruleKey: `payroll.annual_report.${statementsYear}` },
        ],
      },
      select: { ruleKey: true, dueDate: true, completedAt: true },
      orderBy: { dueDate: "asc" },
    }),
  ]);
  const overview = requests.length
    ? await loadYearEnd(prisma, adjustmentYear).catch((error) => {
        if (!(error instanceof PayrollTableMissingError)) throw error;
        return null;
      })
    : null;
  const excluded = new Set(
    overview?.rows.filter((row) => row.notAdjustedReason).map((row) => row.employee.id),
  );
  const submissions = requests.filter((row) => !excluded.has(row.employeeId));
  const confirmed = submissions.filter(({ status }) => status === "accepted").length;
  const intakeDue = submissions
    .filter(({ status }) => status !== "accepted")
    .map(({ dueDate }) => fromDbDate(dueDate))
    .sort()[0];
  const resident = residentYearData.payments.find(({ paid }) => !paid);
  const assessment = deadlines.find(
    ({ ruleKey, dueDate }) =>
      ruleKey === "annual.withholding-special-jul" && fromDbDate(dueDate).startsWith(`${year}-`),
  );
  const annualReport = deadlines.find(
    ({ ruleKey }) => ruleKey === `payroll.annual_report.${statementsYear}`,
  );
  const bonus = deadlines.find(({ ruleKey }) => ruleKey?.startsWith("payroll.bonus_report."));
  const filingsHref = `/payroll/annual/filings?year=${year}`;
  const laborYear = month < 4 ? year - 1 : year;
  const labor =
    features.payroll && features.annualLaborRenewal
      ? await loadLaborRenewal(prisma, laborYear)
      : null;
  const remaining = labor?.result?.payments.find(
    (_, index) => !labor.posted.some((row) => row.period === index + 1),
  );
  const items = [
    ...(features.laborRegisters
      ? [
          {
            href: "/payroll/annual/labor",
            label: "労働関係帳簿",
            state: "賃金台帳・労働者名簿",
            due: null,
          },
        ]
      : []),
    {
      href: `/payroll/year-end?year=${adjustmentYear}`,
      label: "年末調整",
      state: priorPending
        ? `前年分 未確定 ${priorPending} 人`
        : features.yearEndSelfService
          ? submissions.length
            ? `確認済み ${confirmed} / ${submissions.length} 人`
            : "依頼なし"
          : "経理で入力",
      due: intakeDue,
    },
    {
      href: `/payroll/annual/resident-tax?year=${residentYear}`,
      label: "住民税の特別徴収",
      state: `${residentYear} 年度${resident ? " · 未納付" : ""}`,
      due: resident?.dueDate ?? null,
    },
    {
      href: `${filingsHref}#assessment`,
      label: "算定基礎",
      state: assessment?.completedAt
        ? "提出済み"
        : !filings.juneReady
          ? "6 月の支給待ち"
          : !filings.review.length
            ? "対象者なし"
            : filings.complete
              ? "書き出し可"
              : "未確定あり",
      due: assessment ? fromDbDate(assessment.dueDate) : null,
    },
    ...(labor
      ? [
          {
            href: `/payroll/annual/labor-insurance?year=${laborYear}`,
            label: "年度更新",
            state: !labor.result
              ? "要確認"
              : !labor.applies
                ? "来年度から"
                : labor.ratesChanged
                  ? "料率変更"
                  : labor.changed
                    ? "賃金変更"
                    : !labor.version
                      ? "未保存"
                      : remaining
                        ? "納付待ち"
                        : "登録済み",
            due: labor.version
              ? (remaining?.dueDate ?? null)
              : labor.applies && laborDueDates(laborYear)[0]! >= today
                ? laborDueDates(laborYear)[0]!
                : null,
          },
        ]
      : []),
    {
      href: `/payroll/statements?year=${statementsYear}`,
      label: "法定調書",
      state: annualReport?.completedAt ? "提出済み" : `${statementsYear} 年分`,
      due: annualReportDueDate(statementsYear),
    },
    {
      href: "/payroll/bonus",
      label: "賞与",
      state: bonus ? "届出待ち" : bonuses.length ? "確定済み" : "確定なし",
      due: bonus ? fromDbDate(bonus.dueDate) : null,
    },
  ];

  return (
    <>
      <PayrollHeader title="給与" section="annual" />
      <Table label="年次の手続き" className="max-w-3xl">
        <TableHead {...COLUMNS}>
          <Th>手続き</Th>
          <Th>状態</Th>
          <Th sm="hide">期日</Th>
        </TableHead>
        {items.map(({ href, label, state, due }) => (
          <TableRow key={label} {...COLUMNS}>
            <Td>
              <Link href={href} className="font-bold underline-offset-4 hover:underline">
                {label}
              </Link>
            </Td>
            <Td className="text-sm text-muted">
              <span className="block">{state}</span>
              {due ? <span className="num block md:hidden">期日 {formatDate(due)}</span> : null}
            </Td>
            <Td sm="hide" className="num">
              {formatDate(due)}
            </Td>
          </TableRow>
        ))}
      </Table>
    </>
  );
}
