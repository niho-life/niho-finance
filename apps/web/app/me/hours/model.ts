import type { HoursCalendar } from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";

export type Day = HoursCalendar["days"][number];
export type Row = Day["rows"][number];
export type Item = HoursCalendar["items"][number];
export type Allocation = Row & { percent?: number };
export type Change = Pick<Day, "date" | "revision" | "rows">;
export const blank = { key: "", minutes: 0, note: "" };
export function colorNumber(id: string) {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.codePointAt(0)!) % 8;
  return hash;
}
export function total(rows: Row[]) {
  return rows.reduce((sum, r) => sum + r.minutes, 0);
}
export function blocked(data: HoursCalendar, day: Day) {
  if (day.date > data.today) return "今日より後です";
  if (data.closed && day.date <= data.closed) return "確定済みです";
  return "";
}
/** いちばん近い記録のある日の行。今は足せない案件と社内業務は写さない。 */
export function previous(data: HoursCalendar, day: Day) {
  const earlier = data.days.filter((d) => d.date < day.date && d.rows.length).at(-1);
  const open = new Set(data.items.filter((i) => i.open).map((i) => i.key));
  return (earlier?.rows ?? data.prior)
    .filter((r) => open.has(r.key))
    .map((r) => ({ ...r, note: "" }));
}
export function addRows(rows: Row[], extra: Row[]) {
  const next = new Map(rows.map((r) => [r.key, r]));
  for (const row of extra) {
    const existing = next.get(row.key);
    next.set(
      row.key,
      existing
        ? { ...existing, minutes: existing.minutes + row.minutes, note: existing.note || row.note }
        : row,
    );
  }
  return [...next.values()];
}
export function validate(day: Change) {
  if (day.rows.some((r) => !r.key || !Number.isInteger(r.minutes) || r.minutes < 1))
    return "案件・社内業務と時間を確認してください";
  if (new Set(day.rows.map((r) => r.key)).size !== day.rows.length)
    return "同じ業務が重複しています";
  if (total(day.rows) > 1440) return displayDate(day.date) + " の合計は24時間以内にしてください";
  return "";
}
export function transfer(data: HoursCalendar, source: Day, target: Day, row: Row, copy: boolean) {
  const error = blocked(data, source) || blocked(data, target);
  if (error) return { error };
  if (source.date === target.date) return { error: "別の日を選んでください" };
  if (
    !data.items.find((i) => i.key === row.key)?.open &&
    !target.rows.some((r) => r.key === row.key)
  )
    return { error: "対象外の案件・社内業務です" };
  const destination = { ...target, rows: addRows(target.rows, [row]) };
  const days = [
    { ...source, rows: copy ? source.rows : source.rows.filter((r) => r.key !== row.key) },
    destination,
  ];
  return { days, error: validate(destination) };
}
export function allocate(entries: Allocation[], worked: number) {
  const percentages = entries.filter((r) => r.percent !== undefined);
  const sum = percentages.reduce((n, r) => n + r.percent!, 0);
  let remaining = worked;
  return entries.map(({ percent, ...row }) => {
    if (percent === undefined) return row;
    const minutes =
      sum === 100 && row.key === percentages.at(-1)?.key
        ? remaining
        : Math.floor((worked * percent) / 100);
    remaining -= minutes;
    return { ...row, minutes };
  });
}
export function bulk(data: HoursCalendar, selected: Day[], entries: Allocation[]) {
  const invalid = { days: [], minutes: 0 };
  if (!selected.length) return { ...invalid, error: "日を選んでください" };
  if (!entries.length || new Set(entries.map((r) => r.key)).size !== entries.length)
    return { ...invalid, error: "内訳を確認してください" };
  if (
    entries.some(
      (r) =>
        r.percent !== undefined &&
        (!Number.isInteger(r.percent) || r.percent < 1 || r.percent > 100),
    )
  )
    return { ...invalid, error: "割合は1〜100の整数で入力してください" };
  if (entries.some((r) => !r.key)) return { ...invalid, error: "案件・社内業務を選んでください" };
  const days: Change[] = [];
  let minutes = 0;
  for (const day of selected) {
    const error = blocked(data, day);
    if (error) return { ...invalid, error };
    if (entries.some((r) => r.percent !== undefined) && !day.work?.minutes)
      return { ...invalid, error: "勤務時間のある日を選んでください" };
    const extra = allocate(entries, day.work?.minutes ?? 0);
    const change = { ...day, rows: addRows(day.rows, extra) };
    const issue = validate({ ...day, rows: extra }) || validate(change);
    if (issue) return { ...invalid, error: issue };
    days.push(change);
    minutes += total(change.rows) - total(day.rows);
  }
  return { days, minutes, error: "" };
}
export function payload(days: Change[]) {
  return days.map(({ date, revision, rows }) => ({
    date,
    expectedRevision: revision,
    rows: rows.map(({ key, minutes, note }) => ({
      ...(key.startsWith("d:") ? { dealId: key.slice(2) } : { categoryId: key.slice(2) }),
      minutes,
      note,
    })),
  }));
}
export function label(item: Item) {
  return [item.title, item.customerName].filter(Boolean).join(" / ");
}
