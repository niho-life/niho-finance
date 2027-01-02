import { loadHoursReport } from "@niho-finance/db";
import { displayDate, formatHours, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { formatMonth } from "@/lib/format";
import { notFound, redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { ButtonLink } from "@/components/ui/button";
import { customerData } from "../../data";
import { CustomerHeader } from "../../header";
import type { Query } from "../../view";

export const metadata = { title: "工数の内訳" };
export default async function PersonPage({
  params,
  searchParams,
}: Query & { params: Promise<{ userId: string }> }) {
  await requirePageRole("hours");
  if (!(await loadCompanyFeatures()).hours) redirect("/customers");
  const { prisma, context } = await customerData();
  const { month } = await searchParams;
  const { userId } = await params;
  const data = await loadHoursReport(
    prisma,
    {
      unit: "day",
      userIds: [userId],
      month: month && isCalendarDate(month + "-01") ? month : context.today.slice(0, 7),
    },
    { actor: (await selfServiceIdentity()).email },
  );
  const person = data.people.find((p) => p.id === userId);
  if (!person) notFound();
  const totals = new Map<string, { title: string; minutes: number }>();
  for (const row of person.rows) {
    const item = totals.get(row.key) ?? { title: row.title, minutes: 0 };
    item.minutes += row.minutes;
    totals.set(row.key, item);
  }
  const dates = [...new Set([...person.rows, ...person.days].map((r) => r.date))].sort();
  return (
    <>
      <CustomerHeader current="hours" context={context} />
      <ButtonLink
        className="min-h-11"
        href={"/customers/hours?by=person&unit=day&month=" + data.month}
      >
        一覧に戻る
      </ButtonLink>
      <h2 className="my-4 font-bold">
        {person.name} {formatMonth((data.month + "-01") as CalendarDate)}{" "}
        {formatHours(person.total)}
      </h2>
      <h3 className="font-bold">案件・社内業務</h3>
      {[...totals].map(([key, row]) => (
        <div key={key} className="flex justify-between gap-2 border-t border-border py-2">
          <span>{row.title}</span>
          <span className="whitespace-nowrap tabular-nums">{formatHours(row.minutes)}</span>
        </div>
      ))}
      <h3 className="mt-5 font-bold">日別内訳</h3>
      {dates.map((date) => {
        const rows = person.rows.filter((r) => r.date === date);
        const work = person.days.find((d) => d.date === date);
        return (
          <section className="border-t border-border py-2" key={date}>
            <div className="flex flex-wrap items-center gap-2">
              <strong className="whitespace-nowrap">{displayDate(date)}</strong>
              <span className="whitespace-nowrap">
                {formatHours(rows.reduce((n, r) => n + r.minutes, 0))}
              </span>
              {work && (
                <span className="whitespace-nowrap">
                  {work.minutes !== null
                    ? "勤務 " + formatHours(work.minutes)
                    : work.state === "working"
                      ? "記録中"
                      : work.state === "leave"
                        ? "休暇"
                        : "勤怠を確認"}
                </span>
              )}
              {person.missing?.includes(date) && <span className="whitespace-nowrap">未入力</span>}
              {person.proxy && date <= data.today && (!data.closed || date > data.closed) && (
                <ButtonLink
                  className="min-h-11"
                  href={"/me/hours?date=" + date + "&user=" + encodeURIComponent(userId)}
                >
                  代理で修正
                </ButtonLink>
              )}
            </div>
            {rows.map((r) => (
              <div key={r.key} className="flex justify-between gap-2 py-1">
                <span>
                  {r.title}
                  {r.note && <span className="block text-muted">{r.note}</span>}
                </span>
                <span className="whitespace-nowrap tabular-nums">{formatHours(r.minutes)}</span>
              </div>
            ))}
          </section>
        );
      })}
      {!dates.length && <p>記録がありません</p>}
      {person.proxy && !dates.some((d) => d <= data.today && (!data.closed || d > data.closed)) && (
        <ButtonLink
          className="min-h-11"
          href={"/me/hours?date=" + data.month + "-01&user=" + encodeURIComponent(userId)}
        >
          代理で修正
        </ButtonLink>
      )}
    </>
  );
}
