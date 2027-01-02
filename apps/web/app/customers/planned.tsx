"use client";
import { useState } from "react";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatDate } from "@/lib/format";
import type { listCustomerTasks } from "@niho-finance/db";
import type { Context } from "./data";
import { TaskControls, TaskEditor, AddTask, type TaskTarget } from "./task";
import { day, dueColor, handlerName, customerUrl } from "./view";

/** One line of columns on a wide screen, wrapped text on a phone. */
const ROW =
  "flex min-h-11 min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-3 hover:text-primary-ink md:grid md:grid-cols-[6rem_minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,6rem)]";

export function Planned({
  context,
  groups,
  limit,
  assigneeId,
  more,
}: {
  context: Context;
  groups: Awaited<ReturnType<typeof listCustomerTasks>>;
  limit: number;
  assigneeId: string;
  more: boolean;
}) {
  const [next, setNext] = useState<TaskTarget | null>(null);
  const sections = [
    ["期限超過", groups.overdue],
    ["今日", groups.today],
    ["7 日以内", groups.withinWeek],
    ["それより後", groups.later],
  ] as const;
  const empty = !groups.withoutTasks.length && sections.every(([, rows]) => !rows.length);
  return (
    <>
      {empty && (
        <EmptyState
          title="予定はありません"
          action={
            assigneeId && context.handlers.length > 1 ? (
              <ButtonLink size="sm" href={customerUrl("/customers", { assigneeId: "" })}>
                全員の予定を見る
              </ButtonLink>
            ) : null
          }
        />
      )}
      {sections.map(
        ([title, rows]) =>
          rows.length > 0 && (
            <section key={title} className="mb-5">
              <h2 className="mb-2 font-bold">{title}</h2>
              {rows.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-wrap items-center gap-2 border-b border-border py-2"
                >
                  <Link
                    className={ROW}
                    href={customerUrl("/customers/" + task.customerId, { task: task.id })}
                  >
                    <span className={dueColor(day(task.dueOn), context.today)}>
                      {formatDate(day(task.dueOn))}
                    </span>
                    <strong>{task.content}</strong>
                    <span>{task.customer.name}</span>
                    <span className="empty:hidden md:empty:block">{task.deal?.title}</span>
                    <span className="text-muted">{handlerName(task.assignee)}</span>
                  </Link>
                  <TaskControls task={task} addNext={setNext} />
                </div>
              ))}
              {title === "それより後" && more && (
                <ButtonLink href={customerUrl("/customers", { assigneeId, limit: limit + 50 })}>
                  さらに表示
                </ButtonLink>
              )}
            </section>
          ),
      )}
      {groups.withoutTasks.length > 0 && (
        <section>
          <h2 className="font-bold">予定のない案件</h2>
          {groups.withoutTasks.map((deal) => (
            <div
              key={deal.id}
              className="flex flex-wrap items-center gap-3 border-b border-border py-2"
            >
              <Link
                className="flex min-h-11 min-w-0 flex-1 basis-48 flex-wrap items-center gap-x-3 hover:text-primary-ink"
                href={customerUrl("/customers/" + deal.customerId, { deal: deal.id })}
              >
                <strong>{deal.title}</strong>
                {deal.customer.name}
                <span className="text-muted">{handlerName(deal.assignee)}</span>
              </Link>
              <AddTask context={context} target={{ ...deal, dealId: deal.id }} />
            </div>
          ))}
        </section>
      )}
      {next && <TaskEditor target={next} context={context} close={() => setNext(null)} />}
    </>
  );
}
