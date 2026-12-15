import { loadResidentTaxYear, taxYearForDate } from "@niho-finance/db";
import { formatYen } from "@niho-finance/ledger";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { PayrollHeader } from "../../_components/payroll-header";
import { db } from "@/lib/data";
import { Notices } from "./notices";

export const metadata = { title: "住民税の特別徴収" };

export default async function ResidentTaxPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; view?: string }>;
}) {
  const { year: query, view } = await searchParams;
  const paymentsView = view === "payments";
  const selected = typeof query === "string" && /^[2-9]\d{3}$/.test(query) ? Number(query) : null;
  const now = new Date();
  const year = selected ?? taxYearForDate(now);
  const next =
    Number(
      new Intl.DateTimeFormat("en", { timeZone: "Asia/Tokyo", month: "numeric" }).format(now),
    ) === 5 && !selected;
  const displayYear = next ? year + 1 : year;
  const data = await loadResidentTaxYear(await db(), displayYear);
  return (
    <>
      <PayrollHeader
        section="annual"
        title="住民税"
        back={{ href: "/payroll/annual", label: "給与 › 年次" }}
      />
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="住民税の表示" className="flex flex-wrap gap-1.5">
            {[
              { label: "従業員ごと", mode: "employees" },
              { label: "市区町村ごと（納付）", mode: "payments" },
            ].map(({ label, mode }) => {
              const active = (mode === "payments") === paymentsView;
              return (
                <Link
                  key={mode}
                  href={`/payroll/annual/resident-tax?year=${displayYear}&view=${mode}`}
                  aria-current={active ? "page" : undefined}
                  className={buttonClass({ size: "sm", variant: active ? "primary" : "secondary" })}
                >
                  {label}
                </Link>
              );
            })}
          </nav>
          <form className="flex flex-wrap items-center gap-2">
            {paymentsView ? <input type="hidden" name="view" value="payments" /> : null}
            <label htmlFor="resident-year" className="text-sm font-bold">
              通知書の年度
            </label>
            <Input
              id="resident-year"
              name="year"
              type="number"
              min={2000}
              max={9998}
              defaultValue={displayYear}
              className="w-24"
            />
            <Button type="submit" size="sm">
              表示
            </Button>
          </form>
        </div>
        <Notices
          showNotices={!paymentsView}
          year={displayYear}
          people={data.employees}
          notices={data.notices.map((notice) => ({
            ...notice,
            amounts: notice.amounts.map(String),
          }))}
        />
        <p className="text-sm">
          入社・退社や徴収の切替は{" "}
          <Link href="/payroll/employees/onboarding" className="font-bold underline">
            入社・退社の手続き
          </Link>{" "}
          で確認できます。
        </p>
        {paymentsView ? (
          <section className="space-y-3">
            <h2 className="font-bold">市区町村ごとの納付</h2>
            <p className="text-sm text-muted">
              {data.special ? "承認済みの納期の特例（6 月・12 月）" : "毎月納付（翌月 10 日）"}
            </p>
            {data.specialUnavailable ? (
              <p role="status" className="rounded-lg bg-warn-soft p-3 text-sm text-warn">
                給与を受け取る人が 10
                人以上のため、毎月納付になります。納期の特例の要件を欠いた届出を市区町村へ提出してください。
              </p>
            ) : null}
            {data.payments.length === 0 ? (
              <p className="text-sm text-muted">確定した住民税はまだありません。</p>
            ) : null}
            {data.payments.map((group) => {
              const total = group.breakdown.reduce((sum, { amount }) => sum + amount, 0n);
              const withheld = group.months.reduce((sum, { total }) => sum + total, 0n);
              return (
                <details
                  key={group.key}
                  className="min-w-0 rounded-card border border-border bg-surface p-3"
                  open={!group.paid}
                >
                  <summary className="cursor-pointer text-sm font-bold">
                    {group.dueDate} · {formatYen(total)} 円{group.paid ? " · 納付済み" : ""}
                  </summary>
                  <dl className="mt-2 divide-y divide-border">
                    {group.breakdown.map(({ municipality, amount, designation }) => (
                      <div
                        key={municipality}
                        className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2 text-sm"
                      >
                        <dt className="break-words">
                          {municipality || "市区町村未設定"}
                          {designation ? (
                            <span className="block text-xs text-muted">指定番号 {designation}</span>
                          ) : null}
                        </dt>
                        <dd className="num whitespace-nowrap">{formatYen(amount)} 円</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 text-sm">
                    {group.months.map(({ month }) => `${Number(month.slice(5))} 月`).join("・")}
                    の支給で預かった住民税 {formatYen(withheld)} 円 ·{" "}
                    {total === withheld ? "納付の内訳と一致" : "差額を確認"}
                  </p>
                </details>
              );
            })}
          </section>
        ) : null}
      </div>
    </>
  );
}
