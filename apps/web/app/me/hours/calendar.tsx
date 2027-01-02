"use client";
import { useState, useRef, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  addDays,
  displayDate,
  formatHours,
  formatMonthDay,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { HoursCalendar } from "@niho-finance/db";
import { Button, ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { DayDialog, workLabel } from "./day-dialog";
import { BulkDialog } from "./bulk-dialog";
import { hoursAction } from "./actions";
import {
  blocked,
  colorNumber,
  total,
  transfer,
  payload,
  type Change,
  type Day,
  type Row,
} from "./model";

export function Calendar({ data }: { data: HoursCalendar }) {
  const router = useRouter();
  const toast = useToast();
  const { view, days, proxy } = data;
  const month = view === "month";
  const [selected, setSelected] = useState(data.date);
  const [dialog, setDialog] = useState<"bulk" | { date: CalendarDate; key?: string } | null>(null);
  const [sending, setBusy] = useState(false);
  const [refreshing, refresh] = useTransition();
  const busy = sending || refreshing;
  const [snapshot, setSnapshot] = useState(data);
  const [error, setError] = useState("");
  const dragging = useRef<{ day: Day; row: Row } | null>(null);
  const selectedDay = days.find((d) => d.date === selected)!;
  const first = days.find((d) => d.inPeriod)!;
  const last = days.filter((d) => d.inPeriod).at(-1)!;
  const link = (date: CalendarDate, mode = view) =>
    "/me/hours?date=" +
    date +
    "&view=" +
    mode +
    (proxy ? "&user=" + encodeURIComponent(proxy.id) : "");
  function done(changes: Change[]) {
    setSelected(changes.at(-1)!.date);
    setSnapshot({
      ...snapshot,
      days: snapshot.days.map((d) => ({ ...d, ...changes.find((c) => c.date === d.date) })),
    });
    refresh(() => router.refresh());
  }
  async function drop(target: Day, copy: boolean) {
    const origin = dragging.current;
    dragging.current = null;
    if (!origin || busy || proxy) return;
    const result = transfer(data, origin.day, target, origin.row, copy);
    setError(result.error);
    if (!result.days || result.error) return;
    setBusy(true);
    try {
      const response = await hoursAction({ days: payload(result.days) });
      if (response.ok) {
        done(result.days);
        toast(copy ? "工数を写しました" : "工数を移しました");
      } else setError(response.error);
    } catch {
      setError("保存できませんでした。もう一度試してください");
    } finally {
      setBusy(false);
    }
  }
  function open(day: Day, key?: string) {
    if (!busy) {
      setSnapshot(data);
      setSelected(day.date);
      setDialog({ date: day.date, ...(key !== undefined && { key }) });
      setError("");
    }
  }
  function blocks(day: Day, layout: "week" | "month" | "list") {
    const compact = layout === "month";
    const locked = blocked(data, day);
    const rows = compact ? day.rows.slice(0, 3) : day.rows;
    return (
      <>
        {rows.map((row) => {
          const item = data.items.find((i) => i.key === row.key)!;
          const color = colorNumber(row.key.slice(2));
          const deal = row.key.startsWith("d:");
          const draggable = !proxy && !locked && !busy;
          return (
            <button
              key={row.key}
              type="button"
              draggable={draggable}
              onDragStart={(e) => {
                dragging.current = { day, row };
                e.dataTransfer.effectAllowed = "copyMove";
                e.dataTransfer.setData("text/plain", item.title);
              }}
              onDragEnd={() => {
                dragging.current = null;
              }}
              onClick={() => open(day, row.key)}
              title={
                item.title +
                " " +
                item.customerName +
                " " +
                formatHours(row.minutes) +
                (row.note ? " メモ" : "")
              }
              className={
                "flex w-full min-w-0 rounded-lg text-left text-sm tabular-nums " +
                (compact ? "min-h-7 items-center gap-1 px-1.5" : "min-h-11 flex-col px-2 py-0.5")
              }
              style={{
                backgroundColor: deal ? "var(--hours-" + color + ")" : "var(--track)",
                color: deal ? "var(--hours-ink-" + color + ")" : "var(--text)",
                minHeight: layout === "week" ? Math.max(44, (row.minutes * 44) / 60) : undefined,
              }}
            >
              <span className="block w-full truncate font-bold">
                {item.title} {compact && item.customerName}
              </span>
              <span className={compact ? "shrink-0 text-xs" : "block w-full truncate"}>
                {formatHours(row.minutes)} {row.note && "メモ"} {!compact && item.customerName}
              </span>
            </button>
          );
        })}
        {compact && day.rows.length > rows.length && (
          <span>ほか {day.rows.length - rows.length} 件</span>
        )}
        {!compact && (
          <div className="mt-auto space-y-1">
            {day.work && <p>{workLabel(day)}</p>}
            {locked ? (
              <p>{locked}</p>
            ) : (
              <Button
                className="min-h-11 w-full px-1"
                disabled={busy}
                onClick={() => open(day, "")}
              >
                工数を追加
              </Button>
            )}
          </div>
        )}
      </>
    );
  }
  const props = {
    data: snapshot,
    reload: setSnapshot,
    close: () => setDialog(null),
    done,
  };
  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <PageHeader
        title={proxy ? proxy.name + " 代理修正" : "工数"}
        meta={formatHours(days.reduce((n, d) => n + (d.inPeriod ? total(d.rows) : 0), 0))}
        actions={
          !proxy && (
            <Button
              className="min-h-11"
              variant="primary"
              disabled={busy || !days.some((d) => d.inPeriod && !blocked(data, d))}
              onClick={() => {
                setSnapshot(data);
                setDialog("bulk");
              }}
            >
              まとめて登録
            </Button>
          )
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="表示"
          options={(["week", "month"] as const).map((mode) => ({
            label: mode === "week" ? "週" : "月",
            href: link(selected, mode),
            current: mode === view,
            onClick: () => {
              document.cookie =
                "hours-view=" + mode + "; Path=/me/hours; Max-Age=31536000; SameSite=Lax";
            },
          }))}
        />
        <ButtonLink className="min-h-11" href={link(addDays(first.date, -1))}>
          前へ
        </ButtonLink>
        <ButtonLink className="min-h-11" href={link(data.today)}>
          今日
        </ButtonLink>
        <ButtonLink className="min-h-11" href={link(addDays(last.date, 1))}>
          次へ
        </ButtonLink>
        <strong>
          {month
            ? displayDate(first.date).slice(0, 7)
            : displayDate(first.date) + " – " + displayDate(last.date)}
        </strong>
      </div>
      {data.unfilled.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          未入力の日
          {data.unfilled.map((date) => (
            <Link
              key={date}
              className="inline-flex min-h-11 min-w-11 items-center text-primary-ink"
              href={link(date)}
            >
              {formatMonthDay(date)}
            </Link>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="grid grid-cols-7 gap-px bg-border max-md:gap-0 max-md:-mx-2.5">
        {Array.from("日月火水木金土").map((name) => (
          <span key={name} className="bg-surface py-1 text-center">
            {name}
          </span>
        ))}
        {days.map((day) => (
          <div
            key={day.date}
            className={
              "flex min-w-0 flex-col gap-1 md:p-1 " + (day.off ? "bg-surface-2" : "bg-surface")
            }
            onDragOver={(e) => {
              if (dragging.current) {
                e.preventDefault();
                e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              void drop(day, e.altKey);
            }}
          >
            <button
              type="button"
              aria-label={displayDate(day.date) + " " + formatHours(total(day.rows))}
              aria-pressed={selected === day.date}
              aria-current={day.date === data.today ? "date" : undefined}
              className={
                "min-h-11 w-full text-xs tabular-nums md:text-sm " +
                (!day.inPeriod ? "text-muted" : "") +
                " max-md:aria-pressed:bg-track"
              }
              onClick={() => {
                setSelected(day.date);
                if (window.matchMedia("(min-width: 768px)").matches) open(day);
              }}
            >
              <span
                className={
                  "inline-flex size-6 items-center justify-center rounded-full " +
                  (day.date === data.today ? "bg-primary-ink font-bold text-white" : "")
                }
              >
                {Number(day.date.slice(-2))}
              </span>
              <span className="block min-h-5">
                {day.rows.length
                  ? formatHours(total(day.rows))
                  : day.date < data.today && day.work?.minutes
                    ? "未入力"
                    : ""}
              </span>
            </button>
            <div className="hidden flex-1 flex-col gap-1 md:flex">{blocks(day, view)}</div>
          </div>
        ))}
      </div>
      <section className="space-y-2 md:hidden">
        <h2 className="font-bold">{displayDate(selectedDay.date)}</h2>
        {blocks(selectedDay, "list")}
      </section>
      {dialog === "bulk" ? (
        <BulkDialog {...props} />
      ) : (
        dialog && (
          <DayDialog
            {...props}
            day={snapshot.days.find((d) => d.date === dialog.date)!}
            {...(dialog.key !== undefined && { initial: dialog.key })}
          />
        )
      )}
    </div>
  );
}
