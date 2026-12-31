import Link from "next/link";
import { requirePageRole } from "@/lib/authz";
import { loadPayrollFilings, todayInJapan } from "@niho-finance/db";
import { formatYen } from "@niho-finance/ledger";
import { KENPO_BRANCHES, yearMonthLabel } from "@niho-finance/payroll";
import { Button, buttonClass } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { PayrollHeader } from "../../_components/payroll-header";
import { db } from "@/lib/data";
import {
  AssessmentCorrection,
  BaseDaysForm,
  CancelNotice,
  UnpaidMonths,
} from "./assessment-fields";
import { ApplyStandard } from "./apply-standard";

export const metadata = { title: "算定基礎" };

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
  const data = await loadPayrollFilings(await db(), year);
  const branch = KENPO_BRANCHES.find(
    (branch) => branch.prefecture === data.settings.kenpoPrefecture,
  );
  return (
    <>
      <PayrollHeader
        section="annual"
        title="算定基礎"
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
        ) : (
          <section id="assessment" className="scroll-mt-20 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold">算定基礎届</h2>
              {data.complete && data.review.length > 0 ? (
                <a
                  className={buttonClass({ size: "sm" })}
                  href={`/payroll/annual/filings/csv?year=${year}&kind=assessment`}
                >
                  算定基礎届の CSV を書き出す
                </a>
              ) : (
                <Button size="sm" disabled>
                  算定基礎届の CSV を書き出す
                </Button>
              )}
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
                <li className="p-3 text-sm text-muted">提出の対象者なし</li>
              ) : null}
              {data.review.map((item) => {
                const { employeeId, health, pension, months, unrecorded } = item;
                const changed =
                  (health !== null && health !== item.currentHealth) ||
                  (pension !== null && pension !== item.currentPension);
                // A month paid nothing is 0 days whatever is entered.
                const whole = months.filter(
                  ({ prorated, joined, total }) => total > 0n && (!prorated || joined),
                );
                const applied = data.appliedById.get(employeeId);
                return (
                  <li
                    id={`standard-${employeeId}`}
                    key={employeeId}
                    className="space-y-2 p-3 text-sm"
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong className="break-all">{item.name}</strong>
                      <span className={changed ? "font-bold" : "text-muted"}>
                        {unrecorded.length > 0 || item.baseDaysMissing
                          ? "未確定"
                          : changed
                            ? "変わる"
                            : "—"}
                      </span>
                    </div>
                    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <dt className="text-muted">平均報酬（円）</dt>
                        <dd className="num">{item.previous ? "従前の額" : yen(item.average)}</dd>
                      </div>
                      <div>
                        <dt className="text-muted">対象月（基礎日数）</dt>
                        <dd className="flex flex-wrap gap-x-2">
                          {item.used.length
                            ? item.used.map((row) => (
                                <span key={row.month} className="whitespace-nowrap">
                                  {Number(row.month.slice(5))} 月（{row.baseDays}）
                                </span>
                              ))
                            : "—"}
                        </dd>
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
                    {unrecorded.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span>
                          {unrecorded.map((month) => `${Number(month.slice(5))} 月`).join("・")}
                          の支給の記録なし ·{" "}
                          <Link className="underline" href="/payroll/settings/prior-pay">
                            導入前の給与
                          </Link>
                        </span>
                        <UnpaidMonths employeeId={employeeId} months={unrecorded} />
                      </div>
                    )}
                    {item.baseDaysMissing ? (
                      <BaseDaysForm employeeId={employeeId} months={whole} />
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {changed && item.grade ? (
                          <ApplyStandard
                            employeeId={employeeId}
                            month={`${year}-09`}
                            health={health?.toString() ?? null}
                            pension={pension?.toString() ?? null}
                            applied={applied?.health === health && applied?.pension === pension}
                          />
                        ) : null}
                        <AssessmentCorrection
                          key={year}
                          employeeId={employeeId}
                          year={year}
                          months={whole}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {data.excluded.length > 0 && (
              <section className="space-y-2">
                <h3 className="font-bold">提出不要 {data.excluded.length} 人</h3>
                <ul className="divide-y divide-border rounded-card border border-border">
                  {data.excluded.map(({ employeeId, name, reason, notice }) => (
                    <li key={employeeId} className="flex flex-wrap items-center gap-2 p-3 text-sm">
                      <strong className="break-all">{name}</strong>
                      <span className="text-muted">{reason}</span>
                      {notice ? <CancelNotice employeeId={employeeId} year={year} /> : null}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </section>
        )}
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
                        months,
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
                          <span className="text-muted break-words">
                            {yearMonthLabel(effective)}の候補 · 平均 {formatYen(average)} 円
                            {prior ? " · 導入前" : null}
                          </span>
                          {baseDaysMissing ? (
                            <BaseDaysForm employeeId={employeeId} months={months} />
                          ) : (
                            <ApplyStandard
                              employeeId={employeeId}
                              month={effective}
                              health={computed.health.smr.toString()}
                              pension={computed.pension.smr.toString()}
                              applied={applied}
                            />
                          )}
                        </li>
                      ),
                    )}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </>
  );
}
