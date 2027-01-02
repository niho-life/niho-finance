import { loadHoursReport } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { customerData } from "../data";
import { buttonClass, ButtonLink } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { CustomerHeader } from "../header";

import { HoursList } from "./list";

export const metadata = { title: "工数" };
export default async function HoursPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("hours");
  if (!(await loadCompanyFeatures()).hours) redirect("/customers");
  const { prisma, context } = await customerData();
  const params = await searchParams;
  const { month, view, all } = params;
  const by = (params.by ?? view) === "deal" ? "deal" : "person";
  const unit = params.unit === "month" ? "month" : "day";
  const ids = (value: string | string[] | undefined) => [
    ...new Set([value ?? []].flat().filter(Boolean)),
  ];
  const data = await loadHoursReport(
    prisma,
    {
      month:
        typeof month === "string" && isCalendarDate(month + "-01") && month >= "0001-06"
          ? month
          : context.today.slice(0, 7),
      unit,
      userIds: ids(params.user),
      dealIds: ids(params.deal),
    },
    { actor: (await selfServiceIdentity()).email },
  );
  const query = new URLSearchParams({ month: data.month, by, unit });
  for (const id of data.userIds) query.append("user", id);
  for (const id of all === "1" && !data.dealIds.length
    ? data.dealOptions.map((d) => d.id)
    : data.dealIds)
    query.append("deal", id);
  if (view !== undefined || all !== undefined) redirect("/customers/hours?" + query.toString());
  return (
    <>
      <CustomerHeader
        current="hours"
        context={context}
        actions={
          <>
            <ButtonLink className="min-h-11" variant="primary" href="/me/hours">
              工数を記録
            </ButtonLink>
            <MoreMenu>
              <a
                className={buttonClass({ className: "min-h-11" })}
                href={"/customers/hours/export?" + query.toString()}
              >
                CSV を書き出す
              </a>
              <ButtonLink className="min-h-11" href="/customers/hours/settings">
                社内業務と時間単価
              </ButtonLink>
            </MoreMenu>
          </>
        }
      />
      <HoursList data={data} by={by} />
    </>
  );
}
