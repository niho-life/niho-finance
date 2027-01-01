"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { addDays, displayDate, formatMonthDay, type CalendarDate } from "@niho-finance/ledger";
import { formatHours, parseHours, hourDifference } from "@niho-finance/db/hours-math";
import type { HoursWeek } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import { useToast } from "@/components/ui/toast";
import { PageHeader } from "@/components/ui/page-header";
import { hoursAction } from "./actions";

type Day = HoursWeek["days"][number];
type Cell = { key: string; value: string; note: string };
type Item = HoursWeek["items"][number];
function cells(rows: Day["rows"]): Cell[] {
  return rows.map((r) => ({ key: r.key, value: formatHours(r.minutes), note: r.note }));
}
function byKey(a: Cell, b: Cell) {
  return a.key.localeCompare(b.key);
}
function total(rows: Cell[]) {
  return rows.reduce((n, r) => n + (parseHours(r.value) ?? 0), 0);
}
function status(day: Day) {
  const work = day.work;
  return !work
    ? "—"
    : work.state === "finished"
      ? formatHours(work.minutes!)
      : { working: "記録中", leave: "休暇", problem: "勤怠を確認" }[work.state];
}
function label(item: Item) {
  return item.title + (item.customerName ? " / " + item.customerName : "");
}
function dayLabel(date: CalendarDate) {
  return formatMonthDay(date) + "（" + "日月火水木金土"[new Date(date).getUTCDay()] + "）";
}
function Title({ item }: { item: Item }) {
  return (
    <>
      {item.title}
      {item.customerName && <span className="block text-xs text-muted">{item.customerName}</span>}
    </>
  );
}
export function HoursEditor({ data }: { data: HoursWeek }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [draft, setDraft] = useState(() => data.days.map((d) => cells(d.rows)));
  const [added, setAdded] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [baseline, setBaseline] = useState(data.days);
  const dirty = baseline.map(
    (day, i) =>
      JSON.stringify(cells(day.rows).sort(byKey)) !== JSON.stringify([...draft[i]!].sort(byKey)),
  );
  const navigation = useDraftNavigation(dirty.some(Boolean));
  const items = data.items.filter(
    (item) =>
      item.visible ||
      added.includes(item.key) ||
      draft.some((rows) => rows.some((r) => r.key === item.key)),
  );
  const selected = data.days.findIndex((d) => d.date === data.date);
  // 表の上の操作は、選んでいる日と業務に効く。時間の欄を選ぶと、その日と業務に移る。
  const [focus, setFocus] = useState({ day: selected, key: "" });
  const link = (date: CalendarDate) =>
    "/me/hours?date=" + date + (data.proxy ? "&user=" + encodeURIComponent(data.proxy.id) : "");
  function replace(i: number, rows: Cell[]) {
    setDraft((current) => current.map((list, index) => (index === i ? rows : list)));
    setError("");
  }
  function update(i: number, key: string, patch: Partial<Cell>) {
    const rows = draft[i]!;
    const row = rows.find((r) => r.key === key) ?? { key, value: "", note: "" };
    const next = { ...row, ...patch };
    replace(i, [...rows.filter((r) => r.key !== key), ...(next.value ? [next] : [])]);
  }
  function editable(i: number) {
    const date = data.days[i]!.date;
    return date <= data.today && (!data.closed || date > data.closed);
  }
  function save() {
    const days = data.days.flatMap((day, i) =>
      dirty[i]
        ? [
            {
              date: day.date,
              expectedRevision: baseline[i]!.revision,
              rows: draft[i]!.map((r) => ({
                ...(r.key.startsWith("d:")
                  ? { dealId: r.key.slice(2) }
                  : { categoryId: r.key.slice(2) }),
                minutes: parseHours(r.value),
                note: r.note,
              })),
            },
          ]
        : [],
    );
    const bad = days.find(
      (d) =>
        d.rows.some((r) => r.minutes === null) ||
        total(draft[data.days.findIndex((x) => x.date === d.date)]!) > 1440,
    );
    if (bad) {
      setError(displayDate(bad.date) + " の時間を確認してください。合計は24時間以内です");
      return;
    }
    start(async () => {
      const result = await hoursAction({
        days,
        ...(data.proxy && { userId: data.proxy.id, reason }),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const normalized = draft.map((rows) =>
        rows
          .filter((r) => parseHours(r.value))
          .map((r) => ({ ...r, value: formatHours(parseHours(r.value)!), note: r.note.trim() })),
      );
      setDraft(normalized);
      setBaseline(
        baseline.map((day, i) => ({
          ...day,
          revision: result.data.find((r) => r.date === day.date)?.revision ?? day.revision,
          rows: normalized[i]!.map((r) => ({ ...r, minutes: parseHours(r.value)! })),
        })),
      );
      setError("");
      toast("工数を保存しました");
      router.refresh();
    });
  }
  function noteField(i: number, item: Item, className = "") {
    const row = draft[i]!.find((r) => r.key === item.key);
    return (
      <Input
        aria-label={displayDate(data.days[i]!.date) + " " + label(item) + " のメモ"}
        className={"min-h-11 min-w-0 " + className}
        placeholder="メモ"
        maxLength={200}
        value={row?.note ?? ""}
        onChange={(e) => update(i, item.key, { note: e.target.value })}
      />
    );
  }
  function available(i: number, item: Item) {
    return editable(i) && (item.open || baseline[i]!.rows.some((r) => r.key === item.key));
  }
  function entry(i: number, item: Item, placeholder?: string) {
    const row = draft[i]!.find((r) => r.key === item.key);
    if (!available(i, item)) return <span className="whitespace-nowrap">{row?.value || "—"}</span>;
    const minutes = parseHours(row?.value ?? "");
    return (
      <Input
        aria-label={displayDate(data.days[i]!.date) + " " + label(item)}
        aria-invalid={minutes === null}
        className="min-h-11 min-w-0 px-2 text-right tabular-nums"
        inputMode="text"
        value={row?.value ?? ""}
        placeholder={placeholder}
        onFocus={() => setFocus({ day: i, key: item.key })}
        onChange={(e) => update(i, item.key, { value: e.target.value })}
        onBlur={() => {
          if (row && minutes !== null)
            update(i, item.key, { value: minutes ? formatHours(minutes) : "" });
        }}
      />
    );
  }
  function panel(i: number, withNote = false) {
    const day = data.days[i]!;
    const rows = draft[i]!;
    const recorded = total(rows);
    const worked = day.work?.minutes ?? null;
    const gap = worked === null ? null : hourDifference(worked, recorded);
    const previous =
      draft
        .slice(0, i)
        .reverse()
        .find((list) => total(list) > 0) ?? cells(data.prior);
    const copy = previous
      .filter((r) => data.items.some((item) => item.key === r.key && item.open))
      .map((r) => ({ ...r, note: "" }));
    const options = items.filter((item) => available(i, item));
    const item = options.find((o) => o.key === focus.key);
    const noted = withNote && item && parseHours(rows.find((r) => r.key === item.key)?.value ?? "");
    return (
      <div className="my-3 space-y-2">
        <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
          <strong className="hidden whitespace-nowrap md:inline">{dayLabel(day.date)}</strong>
          {data.attendance && <span className="whitespace-nowrap">勤務 {status(day)}</span>}
          <span className="whitespace-nowrap">記録 {formatHours(recorded)}</span>
          {gap && (
            <span className="whitespace-nowrap">
              {gap.difference >= 0 ? "残り " : "差 "}
              {formatHours(gap.difference)}
            </span>
          )}
          {!editable(i) && data.closed && day.date <= data.closed && (
            <span className="whitespace-nowrap">確定済み</span>
          )}
          {editable(i) && !rows.length && copy.length > 0 && (
            <Button className="min-h-11" onClick={() => replace(i, copy)}>
              前の日と同じ
            </Button>
          )}
        </div>
        {editable(i) && (!!gap?.remaining || !!noted) && (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              className="min-h-11 min-w-0 flex-1 basis-40 md:max-w-80"
              aria-label={displayDate(day.date) + " の業務"}
              value={item?.key ?? ""}
              onChange={(e) => setFocus({ day: i, key: e.target.value })}
            >
              <option value="">業務を選択</option>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {label(o)}
                </option>
              ))}
            </Select>
            {!!gap?.remaining && (
              <Button
                className="min-h-11 whitespace-nowrap"
                disabled={!item}
                onClick={() => {
                  const value = rows.find((r) => r.key === item!.key)?.value ?? "";
                  update(i, item!.key, {
                    value: formatHours((parseHours(value) ?? 0) + gap.remaining),
                  });
                }}
              >
                残り {formatHours(gap.remaining)} を入れる
              </Button>
            )}
            {!!noted && noteField(i, item, "flex-1 basis-56")}
          </div>
        )}
      </div>
    );
  }
  const date = data.days[selected]!;
  const difference = (i: number) => {
    const worked = data.days[i]!.work?.minutes;
    return worked === null || worked === undefined
      ? "—"
      : formatHours(hourDifference(worked, total(draft[i]!)).difference);
  };
  const nav = (step: number, label: string) => (
    <Link className="inline-flex min-h-11 items-center px-2" href={link(addDays(data.date, step))}>
      {label}
    </Link>
  );
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <PageHeader
        title={data.proxy ? data.proxy.name + "の工数" : "工数"}
        actions={
          <Button
            variant="primary"
            className="min-h-11"
            disabled={pending || !dirty.some(Boolean) || (!!data.proxy && !reason.trim())}
            onClick={save}
          >
            {pending ? "保存中" : "保存"}
          </Button>
        }
      />
      {data.unfilled.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="whitespace-nowrap">未入力の日</span>
          {data.unfilled.map((day) => (
            <Link
              className="inline-flex min-h-11 items-center whitespace-nowrap text-primary-ink"
              key={day}
              href={link(day)}
            >
              {formatMonthDay(day)}
            </Link>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={pending} className="min-w-0">
        {data.proxy && (
          <label>
            修正理由
            <Input
              className="min-h-11"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        )}
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="hidden items-center md:flex">
            {nav(-7, "前週")}
            <span className="whitespace-nowrap">
              {displayDate(data.start)} – {displayDate(addDays(data.start, 6))}
            </span>
            {nav(7, "翌週")}
          </div>
          <div className="flex items-center md:hidden">
            {nav(-1, "前日")}
            <span className="whitespace-nowrap">{displayDate(date.date)}</span>
            {nav(1, "翌日")}
          </div>
          <Button className="min-h-11" onClick={() => setSearch(!search)}>
            案件を追加
          </Button>
        </div>
        {search && (
          <div className="my-2">
            <Input
              className="min-h-11"
              placeholder="件名・顧客名"
              aria-label="件名・顧客名"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {data.items
              .filter(
                (item) =>
                  item.key.startsWith("d:") &&
                  item.open &&
                  !items.includes(item) &&
                  label(item)
                    .normalize("NFKC")
                    .toLowerCase()
                    .includes(query.normalize("NFKC").toLowerCase()),
              )
              .map((item) => (
                <Button
                  key={item.key}
                  className="block min-h-11 max-w-full whitespace-normal text-left"
                  onClick={() => {
                    setAdded([...added, item.key]);
                    setSearch(false);
                    setQuery("");
                  }}
                >
                  {label(item)}
                </Button>
              ))}
          </div>
        )}
        <div className="hidden md:block">{panel(focus.day, true)}</div>
        <table className="hidden w-full table-fixed text-sm tabular-nums md:table">
          <thead>
            <tr>
              <th className="w-[24%] text-left">案件・社内業務</th>
              {data.days.map((day, i) => (
                <th key={day.date} className="p-0">
                  <button
                    type="button"
                    className={
                      "min-h-11 w-full whitespace-nowrap border-b-2 text-xs " +
                      (i === focus.day ? "border-primary text-primary-ink" : "border-transparent")
                    }
                    aria-pressed={i === focus.day}
                    onClick={() => setFocus({ day: i, key: "" })}
                  >
                    {dayLabel(day.date)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.key} className="border-t border-border">
                <th className="py-1 pr-2 text-left font-normal">
                  <Title item={item} />
                </th>
                {data.days.map((day, i) => (
                  <td className="p-1 align-top text-right" key={day.date}>
                    {entry(i, item)}
                    {draft[i]!.find((r) => r.key === item.key)?.note && (
                      <span className="block whitespace-nowrap text-xs text-muted">メモあり</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            {["合計", ...(data.attendance ? ["勤務時間", "差"] : [])].map((title, index) => (
              <tr key={title} className="border-t border-border">
                <th className="text-left">{title}</th>
                {data.days.map((day, i) => (
                  <td key={day.date} className="px-3 py-2 text-right text-xs whitespace-nowrap">
                    {index === 0
                      ? formatHours(total(draft[i]!))
                      : index === 1
                        ? status(day)
                        : difference(i)}
                  </td>
                ))}
              </tr>
            ))}
          </tfoot>
        </table>
        <div className="md:hidden">
          {panel(selected)}
          {items.map((item) => {
            const row = draft[selected]!.find((r) => r.key === item.key);
            const write = available(selected, item) && !!parseHours(row?.value ?? "");
            return (
              <div
                className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-3 border-t border-border py-2"
                key={item.key}
              >
                <span>
                  <Title item={item} />
                </span>
                <div className="text-right">{entry(selected, item, "0:00")}</div>
                {write && (row?.note || notes.includes(item.key)) ? (
                  <div className="col-span-2 mt-2">{noteField(selected, item)}</div>
                ) : write ? (
                  <Button
                    className="col-start-2 min-h-11"
                    variant="ghost"
                    aria-label={label(item) + " のメモを書く"}
                    onClick={() => setNotes([...notes, item.key])}
                  >
                    メモ
                  </Button>
                ) : (
                  row?.note && <p className="col-span-2 text-sm text-muted">{row.note}</p>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>
      <ConfirmDialog
        open={!!navigation.destination}
        title="保存していない変更があります"
        confirmLabel="変更を破棄して移動"
        onCancel={navigation.cancelNavigation}
        onConfirm={() => router.push(navigation.destination!)}
      />
    </div>
  );
}
