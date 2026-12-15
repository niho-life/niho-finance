import { listCalendarItems, todayInJapan } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { CLOSING_TABS } from "@/components/app-shell/nav-items";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { CalendarSection } from "./_components/calendar-section";

export const metadata: Metadata = { title: CLOSING_TABS[1].label };

/**
 * 期限 (24 §3): the deadlines of every fiscal year from 第 1 期, the open ones by due date and the
 * completed ones folded under them. 完了にする / 未完了に戻す are Server Actions (actions.ts).
 */
export default async function CalendarPage({ searchParams }: PageProps<"/calendar">) {
  const params = await searchParams;
  const status = Array.isArray(params.status) ? params.status[0] : params.status;
  const rawThrough = Array.isArray(params.through) ? params.through[0] : params.through;
  const through = rawThrough && isCalendarDate(rawThrough) ? rawThrough : null;
  const today = todayInJapan();
  const allGroups = await listCalendarItems(await db());
  const groups =
    status === "overdue" || through
      ? allGroups
          .map((group) => ({
            ...group,
            open: group.open.filter(
              (item) =>
                (!through || item.dueDate <= through) &&
                (status !== "overdue" || item.dueDate < today),
            ),
            completed:
              status === "overdue"
                ? []
                : group.completed.filter((item) => !through || item.dueDate <= through),
          }))
          .filter((group) => group.open.length || group.completed.length)
      : allGroups;
  const open = groups.flatMap((group) => group.open);
  const overdue = open.filter((item) => item.dueDate < today).length;

  return (
    <>
      <SectionTabs section="closing" current="deadlines" />
      <PageHeader
        title={CLOSING_TABS[1].label}
        meta={`未完了 ${open.length} 件${overdue > 0 ? `・期限切れ ${overdue} 件` : ""}`}
      />
      <div className="mb-4 flex flex-wrap gap-3 text-[13px] font-bold">
        <Link
          className={status === "overdue" ? "underline" : "text-muted"}
          href={
            through
              ? `/closing?tab=deadlines&status=overdue&through=${through}`
              : "/closing?tab=deadlines&status=overdue"
          }
        >
          期限超過
        </Link>
        <Link
          className={status !== "overdue" && !through ? "underline" : "text-muted"}
          href="/closing?tab=deadlines"
        >
          すべての期限
        </Link>
        {through ? <span className="text-muted">{through.replaceAll("-", "/")} まで</span> : null}
      </div>
      <div className="flex flex-col gap-8">
        {groups.map((group) => (
          <CalendarSection key={group.fiscalYear?.id ?? "none"} group={group} today={today} />
        ))}
      </div>
      {groups.length === 0 ? (
        <p className="text-sm text-muted">条件に合う期限はありません。</p>
      ) : null}
      <p className="mt-6 text-[13px] text-muted">
        期限は名目の日付です（土日祝でも動かしていません）。7
        日前・当日・期限切れの日にメールでも知らせます。
      </p>
    </>
  );
}
