import { requirePageRole } from "@/lib/authz";
import { loadPayrollFilings, todayInJapan } from "@niho-finance/db";
import { formatYen } from "@niho-finance/ledger";
import {
  KENPO_BRANCHES,
  EMPLOYMENT_INSURANCE_LABELS,
  formatRational,
  mul,
  ratio,
  yearMonthLabel,
} from "@niho-finance/payroll";
import { Button, buttonClass } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { PayrollHeader } from "../../_components/payroll-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { ApplyStandard } from "./apply-standard";

export const metadata = { title: "算定基礎・年度更新" };

const yen = (amount: bigint | null) => (amount === null || amount === 0n ? "—" : formatYen(amount));

export default async function FilingsPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  await requirePageRole("payroll");
  const query = (await searchParams).year;
  const year =
    typeof query === "string" && /^[2-9]\d{3}$/.test(query)
      ? Number(query)
      : Number(todayInJapan().slice(0, 4));
  const [{ annualLaborRenewal }, data] = await Promise.all([
    loadCompanyFeatures(),
    loadPayrollFilings(await db(), year),
  ]);
  const branch = KENPO_BRANCHES.find(
    (branch) => branch.prefecture === data.settings.kenpoPrefecture,
  );
  const business = data.settings.employmentInsuranceBusiness;
  const wages = data.labor.reduce((sum, { pay }) => sum + pay, 0n);
  const employment = data.labor.reduce((sum, row) => sum + row.employment, 0n);
  function download(kind: "assessment" | "labor", label: string) {
    return data.juneReady ? (
      <a
        className={buttonClass({ size: "sm" })}
        href={`/payroll/annual/filings/csv?year=${year}&kind=${kind}`}
      >
        {label}
      </a>
    ) : (
      <Button size="sm" disabled>
        {label}
      </Button>
    );
  }
  return (
    <>
      <PayrollHeader
        section="annual"
        title={annualLaborRenewal ? "算定基礎・年度更新" : "算定基礎"}
        back={{ href: "/payroll/annual", label: "給与 › 年次" }}
      />
      <div className="space-y-6">
        <form className="flex flex-wrap items-center gap-2">
          <label htmlFor="filing-year" className="text-sm font-bold">
            届出の年
          </label>
          <Input
            id="filing-year"
            name="year"
            type="number"
            min={2000}
            max={9998}
            defaultValue={year}
            className="w-24"
          />
          <Button type="submit" size="sm">
            表示
          </Button>
        </form>
        {!data.juneReady ? (
          <p className="rounded-lg border border-border p-3 text-sm">6 月の支給待ち</p>
        ) : null}
        <section id="assessment" className="scroll-mt-20 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold">算定基礎届</h2>
            {download("assessment", "算定基礎届の CSV を書き出す")}
          </div>
          {branch ? (
            <p className="text-sm text-muted">協会けんぽ {branch.name}支部</p>
          ) : (
            <a className="underline" href="/payroll/settings">
              給与の設定を開く
            </a>
          )}
          <ul className="divide-y divide-border rounded-card border border-border bg-surface">
            {data.review.length === 0 ? (
              <li className="p-3 text-sm text-muted">対象の確定支給なし</li>
            ) : null}
            {data.review.map((item) => {
              const health = item.currentHealth === 0n ? null : (item.grade?.health.smr ?? null);
              const pension = item.currentPension === 0n ? null : (item.grade?.pension.smr ?? null);
              const changed =
                (health !== null && health !== item.currentHealth) ||
                (pension !== null && pension !== item.currentPension);
              return (
                <li
                  id={`standard-${item.employeeId}`}
                  key={item.employeeId}
                  className="space-y-2 p-3 text-sm"
                >
                  <div className="flex flex-wrap justify-between gap-2">
                    <strong>{item.name}</strong>
                    <span className={changed ? "font-bold" : "text-muted"}>
                      {changed ? "変わる" : "—"}
                    </span>
                  </div>
                  <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <div>
                      <dt className="text-muted">平均報酬（円）</dt>
                      <dd className="num">{yen(item.average)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">健保（円）</dt>
                      <dd className="num">
                        {yen(item.currentHealth)} → {yen(health)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">厚年（円）</dt>
                      <dd className="num">
                        {yen(item.currentPension)} → {yen(pension)}
                      </dd>
                    </div>
                  </dl>
                  {item.baseDaysMissing ? <p className="text-muted">支払基礎日数未入力</p> : null}
                  {changed && item.grade ? (
                    <ApplyStandard
                      employeeId={item.employeeId}
                      month={`${year}-09`}
                      health={health?.toString() ?? null}
                      pension={pension?.toString() ?? null}
                      applied={
                        data.appliedById.get(item.employeeId)?.health === health &&
                        data.appliedById.get(item.employeeId)?.pension === pension
                      }
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
        {data.revisionRows.length > 0 ? (
          <section className="space-y-3">
            <h2 className="font-bold">月額変更の候補</h2>
            <ul className="divide-y divide-border rounded-card border border-border">
              {data.revisionRows.map(({ payMonth, candidates }) => (
                <li key={payMonth} className="space-y-2 p-3 text-sm">
                  <strong>
                    {yearMonthLabel(payMonth)}の支給 · {candidates.length} 人
                  </strong>
                  <ul className="space-y-1">
                    {candidates.map(
                      ({
                        employeeId,
                        name,
                        effective,
                        average,
                        baseDaysMissing,
                        prior,
                        applied,
                        computed,
                      }) => (
                        <li key={employeeId} className="flex flex-wrap gap-x-2">
                          <a
                            href={`/payroll/employees/${employeeId}`}
                            className="font-bold underline"
                          >
                            {name}
                          </a>
                          <span className="text-muted">
                            {yearMonthLabel(effective)}の候補 · 平均 {formatYen(average)} 円
                            {prior ? " · 導入前" : null}
                            {baseDaysMissing ? " · 日数を確認" : ""}
                          </span>
                          <ApplyStandard
                            employeeId={employeeId}
                            month={effective}
                            health={computed.health.smr.toString()}
                            pension={computed.pension.smr.toString()}
                            applied={applied}
                          />
                        </li>
                      ),
                    )}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {annualLaborRenewal ? (
          <section id="labor" className="scroll-mt-20 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold">労働保険の年度更新</h2>
              {download("labor", "年度更新の CSV を書き出す")}
            </div>
            <p className="text-sm text-muted">
              {year - 1} 年 4 月〜{year} 年 3 月の確定分
            </p>
            <dl className="grid gap-3 rounded-card border border-border p-3 text-sm sm:grid-cols-2">
              <div>
                <dt>労災の対象賃金</dt>
                <dd className="num font-bold">{formatYen(wages)} 円</dd>
              </div>
              <div>
                <dt>雇用保険の対象賃金</dt>
                <dd>
                  {business ? (
                    EMPLOYMENT_INSURANCE_LABELS[business]
                  ) : (
                    <a className="underline" href="/payroll/settings">
                      給与の設定を開く
                    </a>
                  )}
                  {data.employmentTable
                    ? `・${formatRational(mul(data.employmentTable.rates.total, ratio(100n)), 2)}%`
                    : business
                      ? "・料率未登録"
                      : null}
                </dd>
                <dd className="num font-bold">{formatYen(employment)} 円</dd>
              </div>
            </dl>
          </section>
        ) : null}
      </div>
    </>
  );
}
