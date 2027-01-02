import Link from "next/link";
import { InfoButton } from "@/components/ui/info-button";
import { formatAmountDisplay } from "@/lib/format";
import { salesHref } from "@/lib/sales-query";
import type { Plan } from "../_lib/cash-plan-view";
import { landingDifference, landingMetrics, landingPeriod } from "../_lib/fiscal-landing";
import { AddUncoveredExpense, type CashPlanChoices } from "./cash-plan-controls";
import { Note, SectionHeading } from "./notices";

function Starting({
  movements,
  invoicing,
  customerDetail,
}: {
  movements: Plan["certainView"]["movements"];
  invoicing: boolean;
  customerDetail: boolean;
}) {
  const links = [
    {
      show: invoicing && !movements.some((move) => move.layer === "recurring"),
      label: "定期請求",
      href: salesHref({ type: "recurring" }),
    },
    {
      show: customerDetail && !movements.some((move) => move.layer === "order"),
      label: "受注した案件",
      href: "/customers/deals",
    },
    {
      show: !movements.some((move) => move.key.startsWith("recurring:")),
      label: "家賃などの定期取引",
      href: "/settings/recurring",
    },
  ].filter((link) => link.show);
  return (
    <>
      <Note>
        帳簿が始まって 1 か月たつと、ここに今期の売上・利益・期末の現預金の見込みを出します。
        {links.length ? "先に次を登録しておくと、見込みに入ります。" : null}
      </Note>
      <div className="flex flex-wrap gap-x-4">
        {links.map(({ label, href }) => (
          <Link
            key={href}
            href={href}
            className="inline-flex min-h-6 items-center text-sm underline"
          >
            {label}
          </Link>
        ))}
      </div>
    </>
  );
}

export function FiscalLanding({
  data,
  editable,
  choices,
  invoicing,
  customerDetail,
}: {
  data: Plan;
  editable: boolean;
  choices: CashPlanChoices;
  invoicing: boolean;
  customerDetail: boolean;
}) {
  const { landing, hasProspects, excludedReceipts } = data;
  if (!landing) return null;
  const { uncovered } = landing;
  return (
    <section className="mb-6">
      <SectionHeading aside={landingPeriod(landing)}>
        <span className="inline-flex items-center gap-1">
          今期の着地
          <InfoButton label="今期の着地">
            登録済みの実績に、受注済みの案件・定期請求・定期取引・給与・契約と、手で足した行を期末まで足した額です。商談中の案件は「商談中も入れると」にだけ入ります。法人税等は入りません。
          </InfoButton>
        </span>
      </SectionHeading>
      {landing.state === "starting" ? (
        <Starting
          movements={data.certainView.movements}
          invoicing={invoicing}
          customerDetail={customerDetail}
        />
      ) : (
        <>
          <dl className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-10">
            {landingMetrics(landing).map(({ key, label, metric }) => (
              <div key={key} className="grid grid-cols-[1fr_auto] items-baseline gap-2 sm:block">
                <dt className="text-xs text-muted">{label}</dt>
                <dd
                  className={`num text-[22px] leading-tight font-semibold sm:text-[26px] ${metric.certain < 0n ? "text-danger" : ""}`}
                >
                  {formatAmountDisplay(metric.certain)}
                  <span className="ml-0.5 text-xs">円</span>
                </dd>
                {hasProspects ? (
                  <dd className="col-span-2 text-xs text-muted">
                    商談中も入れると {formatAmountDisplay(metric.withProspects)} 円
                  </dd>
                ) : null}
                {metric.comparison ? (
                  <dd className="col-span-2 text-xs text-muted">{landingDifference(metric)}</dd>
                ) : null}
                {key === "profit" && landing.beforeConsumptionTax ? (
                  <dd className="col-span-2 text-xs text-muted">消費税の納付を引く前</dd>
                ) : null}
                {key === "cash" && excludedReceipts.count > 0 ? (
                  <dd className="col-span-2 text-xs text-muted">
                    入っていない入金 {excludedReceipts.count} 件・
                    {formatAmountDisplay(excludedReceipts.amount)} 円
                  </dd>
                ) : null}
              </div>
            ))}
          </dl>
          {uncovered.length ? (
            <details className="mt-3 text-sm">
              <summary className="min-h-6 cursor-pointer font-bold">
                予定に入っていない費用 {uncovered.length} 件・月平均{" "}
                {formatAmountDisplay(uncovered.reduce((sum, item) => sum + item.average, 0n))} 円
              </summary>
              <Note>
                直近 6 か月の月平均が 1{" "}
                万円以上で、これからの予定に無い費用です。足すと、着地の利益と現預金に入ります。
              </Note>
              {uncovered.map(({ name, average, accountId }) => (
                <div
                  key={accountId}
                  className="flex min-h-10 max-w-xl flex-wrap items-center gap-3"
                >
                  <span className="mr-auto">{name}</span>
                  <span className="num">月平均 {formatAmountDisplay(average)} 円</span>
                  {editable ? (
                    <AddUncoveredExpense
                      choices={choices}
                      month={data.today.slice(0, 7)}
                      initial={{ name, amount: average.toString(), accountId }}
                    />
                  ) : null}
                </div>
              ))}
            </details>
          ) : null}
        </>
      )}
    </section>
  );
}
