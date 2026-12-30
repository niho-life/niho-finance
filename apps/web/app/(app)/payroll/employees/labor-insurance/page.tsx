import { loadInitialLaborFilings, getPayrollSettings } from "@niho-finance/db";
import { formatYen, parseYenInput } from "@niho-finance/ledger";
import {
  estimateInitialLaborPremium,
  findEmploymentInsuranceTable,
  EMPLOYMENT_INSURANCE_LABELS,
  type EmploymentInsuranceBusiness,
  fromDecimalString,
  mul,
  PayrollTableMissingError,
  ratio,
  workersCompensationRate,
  WORKERS_COMPENSATION_INDUSTRIES,
  type YearMonth,
} from "@niho-finance/payroll";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField, Input } from "@/components/ui/form";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { PayrollHeader } from "../../_components/payroll-header";

function tableAt(date: string, business: EmploymentInsuranceBusiness) {
  try {
    return findEmploymentInsuranceTable(date.slice(0, 7) as YearMonth, business);
  } catch (error) {
    if (error instanceof PayrollTableMissingError) return null;
    throw error;
  }
}

function parseRate(value: string | undefined) {
  if (!value || !/^\d{1,3}(?:\.\d{1,3})?$/.test(value)) return null;
  return mul(fromDecimalString(value), ratio(1n, 1000n));
}

export default async function InitialLaborInsurancePage({
  searchParams,
}: PageProps<"/payroll/employees/labor-insurance">) {
  await requirePageRole("accountant");
  await authorize("accountant");
  const prisma = await db();
  const [basis, settings] = await Promise.all([
    loadInitialLaborFilings(prisma),
    getPayrollSettings(prisma),
  ]);
  const header = (
    <PayrollHeader
      section="employees"
      title="最初の入社の労働保険の届出"
      back={{ href: "/payroll/employees/onboarding", label: "入社・退社の手続き" }}
    />
  );
  if (!basis?.establishedOn || !basis.yearEnd) {
    return (
      <>
        {header}
        <EmptyState title="入社日を登録した従業員がいません" />
      </>
    );
  }
  const params = await searchParams;
  const value = (key: string) => (typeof params[key] === "string" ? params[key] : undefined);
  const laborWages = parseYenInput(value("laborWages") ?? "") ?? basis.laborWages;
  const employmentWages = parseYenInput(value("employmentWages") ?? "") ?? basis.employmentWages;
  const industry = WORKERS_COMPENSATION_INDUSTRIES.find(
    ({ code }) => code === basis.company.workersCompensationIndustry,
  );
  const workersRate = industry && workersCompensationRate(industry.code, basis.establishedOn);
  const business = settings.employmentInsuranceBusiness;
  const useTable = value("manual") !== "1";
  const table =
    business && useTable ? tableAt(basis.employmentOn ?? basis.establishedOn, business) : null;
  const employmentRate =
    employmentWages === 0n ? ratio(0n) : (parseRate(value("employmentRate")) ?? table?.rates.total);
  const employeeRate =
    employmentWages === 0n
      ? ratio(0n)
      : (parseRate(value("employeeRate")) ?? table?.rates.employee);
  const inputProblems = [
    value("laborWages") && parseYenInput(value("laborWages")!) === null
      ? "労災の賃金見込みは円の整数で入力してください"
      : null,
    value("employmentWages") && parseYenInput(value("employmentWages")!) === null
      ? "雇用保険の賃金見込みは円の整数で入力してください"
      : null,
    value("employmentRate") && !parseRate(value("employmentRate"))
      ? "雇用保険率は 1,000 分率で入力してください"
      : null,
    value("employeeRate") && !parseRate(value("employeeRate"))
      ? "本人負担率は 1,000 分率で入力してください"
      : null,
    employmentWages > laborWages
      ? "雇用保険の賃金見込みは労災の賃金見込み以下にしてください"
      : null,
    employmentRate &&
    employeeRate &&
    employeeRate.num * employmentRate.den > employmentRate.num * employeeRate.den
      ? "本人負担率は雇用保険率以下にしてください"
      : null,
  ].filter(Boolean);
  const premium =
    !inputProblems.length && workersRate && employmentRate && employeeRate
      ? estimateInitialLaborPremium({
          laborWages,
          employmentWages,
          workersRate,
          employmentRate,
          employmentEmployeeRate: employeeRate,
        })
      : null;
  return (
    <>
      {header}
      <dl className="mb-5 grid gap-3 text-sm sm:grid-cols-3">
        {[
          ["事業所", basis.company.name],
          ["所在地", basis.company.address ?? "未設定"],
          ["労災保険の事業の種類", industry?.label ?? "未設定"],
          ["保険関係の成立日", formatDate(basis.establishedOn)],
          ["雇用保険の設置日", basis.employmentOn ? formatDate(basis.employmentOn) : "対象者なし"],
          ["対象人数（労災 / 雇用）", `${basis.laborCount} 人 / ${basis.employmentCount} 人`],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <ul
        className="mb-6 divide-y divide-border rounded-card border border-border"
        aria-label="届出"
      >
        {basis.filings
          .filter((filing) => filing.dueDate)
          .map((filing) => (
            <li key={filing.key} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-sm">
              <strong>{filing.title}</strong>
              <span>{filing.office}</span>
              <span>{filing.completed ? "完了" : `期限 ${formatDate(filing.dueDate)}`}</span>
            </li>
          ))}
      </ul>
      <h2 className="mb-2 font-bold">概算保険料</h2>
      <p className="mb-3 text-sm text-muted">
        賃金の見込み期間 {formatDate(basis.establishedOn)} – {formatDate(basis.yearEnd)}
      </p>
      {!industry ? (
        <ButtonLink href="/settings/company" size="sm">
          事業の種類を設定する
        </ButtonLink>
      ) : null}
      <form method="get" className="mt-3 grid max-w-xl gap-3 sm:grid-cols-2">
        <FormField label="労災の賃金見込み（円）" htmlFor="labor-wages">
          <Input
            id="labor-wages"
            name="laborWages"
            inputMode="numeric"
            defaultValue={value("laborWages") ?? String(basis.laborWages)}
          />
        </FormField>
        <FormField label="雇用保険の賃金見込み（円）" htmlFor="employment-wages">
          <Input
            id="employment-wages"
            name="employmentWages"
            inputMode="numeric"
            defaultValue={value("employmentWages") ?? String(basis.employmentWages)}
          />
        </FormField>
        {business ? (
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="manual" value="1" defaultChecked={!useTable} />
            {EMPLOYMENT_INSURANCE_LABELS[business]}の雇用保険率を手入力する
          </label>
        ) : (
          <ButtonLink href="/payroll/settings" size="sm">
            給与の設定を開く
          </ButtonLink>
        )}
        <FormField label="雇用保険率（1,000 分率）" htmlFor="employment-rate">
          <Input
            id="employment-rate"
            name="employmentRate"
            inputMode="decimal"
            defaultValue={value("employmentRate")}
          />
        </FormField>
        <FormField label="本人負担率（1,000 分率）" htmlFor="employee-rate">
          <Input
            id="employee-rate"
            name="employeeRate"
            inputMode="decimal"
            defaultValue={value("employeeRate")}
          />
        </FormField>
        {inputProblems.length ? (
          <ul role="alert" className="text-sm text-danger sm:col-span-2">
            {inputProblems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        <Button type="submit" size="sm" className="w-fit">
          見込みを計算する
        </Button>
      </form>
      {premium ? (
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
          {(
            [
              ["概算保険料", premium.total],
              ["会社負担（前払費用）", premium.company],
              ["本人負担（立替金）", premium.employee],
            ] as const
          ).map(([label, amount]) => (
            <div key={label}>
              <dt className="text-muted">{label}</dt>
              <dd className="num font-bold">{formatYen(amount)} 円</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p role="status" className="mt-3 text-sm text-muted">
          概算保険料 未計算 · 事業の種類と対象年度の保険率を確認
        </p>
      )}
    </>
  );
}
