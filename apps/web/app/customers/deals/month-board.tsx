"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { DealMonthColumn } from "@niho-finance/db";
import { SaveStatus, useRowStatus } from "@/components/settings/inline";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { changeDealMonthAction, undoDealMonthAction } from "../actions";
import type { Context } from "../data";
import { DealNextTask } from "../task";
import { customerUrl, dealHref, dueColor, handlerName, totals } from "../view";

type Card = DealMonthColumn["deals"][number];
type Drag = { from: string; move: (month: string) => Promise<void> };

function MonthCard({
  context,
  deal,
  column,
  choices,
  won,
  start,
  stop,
}: {
  context: Context;
  deal: Card;
  column: DealMonthColumn;
  choices: DealMonthColumn[];
  won: boolean;
  start?: (drag: Drag) => void;
  stop: () => void;
}) {
  const toast = useToast();
  const { pending, track, status } = useRowStatus();
  const editable = !won && !deal.erased;
  const draggable = editable && !pending && !!start;
  const dateLabel = won ? (deal.delivery ? "納期" : "決まった日") : "受注予定日";

  async function move(month: string) {
    if (pending || !editable || month === column.month) return;
    const form = new FormData();
    form.set("id", deal.id);
    form.set("expectedRevision", String(deal.revision));
    form.set("month", month);
    const result = await track(() => changeDealMonthAction(form));
    if (!result.ok) return;
    const { expectedOn, revision } = result.data;
    const undo = new FormData();
    undo.set("id", deal.id);
    undo.set("expectedRevision", String(revision));
    undo.set("expectedOn", deal.date ?? "");
    toast(
      expectedOn
        ? `受注予定日を ${formatDate(expectedOn)} にしました`
        : "受注予定日を未定にしました",
      {
        action: {
          label: "元に戻す",
          run: () => {
            void undoDealMonthAction(undo).then((result) => {
              if (result.ok) toast("元に戻しました");
              else toast(result.error, { tone: "error" });
            });
          },
        },
      },
    );
  }

  return (
    <article
      className="mb-3 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-card border border-border bg-surface p-3 text-sm [overflow-wrap:anywhere]"
      draggable={draggable}
      onDragStart={(event) => {
        if (!draggable || !start) {
          event.preventDefault();
          return;
        }
        start({ from: column.label, move });
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", deal.title);
      }}
      onDragEnd={stop}
    >
      <Link
        className="flex min-h-11 items-center text-base font-bold text-primary-ink"
        href={dealHref(context.profit?.prefix, deal)}
        draggable={false}
      >
        {deal.title}
      </Link>
      <span>{deal.customerName}</span>
      <span className="num">
        {deal.amount === null ? "金額未定" : formatYenDisplay(deal.amount)}
      </span>
      {deal.date && (
        <span
          className={
            won || column.month !== context.today.slice(0, 7)
              ? undefined
              : dueColor(deal.date, context.today)
          }
        >
          {dateLabel} {formatDate(deal.date)}
        </span>
      )}
      <span className="text-muted">担当 {handlerName(deal.assignee)}</span>
      <span>{deal.stageName}</span>
      {!deal.erased && (
        <DealNextTask
          context={context}
          target={{ customerId: deal.customerId, dealId: deal.id, assignee: deal.assignee }}
          nextTask={deal.nextTask}
        />
      )}
      {editable && (
        <Select
          aria-label="月を変える"
          className="min-w-0 max-w-full min-h-11"
          value={column.month ?? column.label}
          disabled={pending}
          onChange={(event) => void move(event.currentTarget.value)}
        >
          {column.month === null && (
            <option disabled value={column.label}>
              {column.label}
            </option>
          )}
          {choices.map(({ month, label }) => (
            <option key={label} value={month!}>
              {label}
            </option>
          ))}
        </Select>
      )}
      {editable && (pending || status.state === "error") && (
        <SaveStatus asCell={false} status={status} />
      )}
    </article>
  );
}

export function MonthBoard({
  context,
  columns,
  kind,
  assigneeId,
  limit,
}: {
  context: Context;
  columns: DealMonthColumn[];
  kind: "open" | "hold" | "won";
  assigneeId: string;
  limit: number;
}) {
  const dragging = useRef<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  function stop() {
    dragging.current = null;
    setOver(null);
  }
  if (!columns.some((column) => column.count))
    return <EmptyState title="この条件の案件はありません" />;
  const choices = columns.filter((column) => column.month !== null);
  return (
    <div className="-mx-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 md:flex md:gap-0 md:overflow-x-auto md:pb-3">
      {columns.map((column) => {
        const { label, month } = column;
        const canDrop = () =>
          desktop && month !== null && dragging.current && dragging.current.from !== label;
        return (
          <section
            key={label}
            className={
              "min-w-0 rounded-card border p-2 [overflow-wrap:anywhere] " +
              // A month without deals stays a narrow target, so that more months fit on the screen.
              (column.count ? "md:min-w-48 md:max-w-72 md:flex-1 " : "md:w-28 md:shrink-0 ") +
              (desktop && over === label ? "border-primary" : "border-transparent")
            }
            onDragOver={(event) => {
              if (!canDrop()) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setOver(label);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
            }}
            onDrop={(event) => {
              if (!canDrop() || month === null) return;
              event.preventDefault();
              const drag = dragging.current!;
              stop();
              void drag.move(month);
            }}
          >
            <h2 className="font-bold">{label}</h2>
            <p className="text-sm num">{totals(column)}</p>
            {column.stages.length > 0 && (
              <div className="mb-3">
                {column.stages.map((stage) => (
                  <p key={stage.id} className="text-xs text-muted num">
                    {stage.name} {totals(stage)}
                  </p>
                ))}
              </div>
            )}
            {column.deals.map((deal) => (
              <MonthCard
                key={deal.id + ":" + deal.revision}
                context={context}
                deal={deal}
                column={column}
                choices={choices}
                won={kind === "won"}
                start={
                  desktop
                    ? (drag) => {
                        dragging.current = drag;
                      }
                    : undefined
                }
                stop={stop}
              />
            ))}
            {column.count > limit && (
              <ButtonLink
                href={customerUrl("/customers/deals", {
                  view: "month",
                  kind,
                  assigneeId,
                  limit: limit + 50,
                })}
              >
                さらに表示
              </ButtonLink>
            )}
          </section>
        );
      })}
    </div>
  );
}
