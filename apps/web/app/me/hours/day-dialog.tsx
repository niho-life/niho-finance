import { useState } from "react";
import type { HoursCalendar } from "@niho-finance/db";
import { displayDate, formatHours } from "@niho-finance/ledger";
import { hourDifference } from "@niho-finance/db/hours-math";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, type DialogProps } from "./dialog";
import { Fields } from "./editor";
import {
  blank,
  blocked,
  label,
  previous,
  total,
  transfer,
  validate,
  type Day,
  type Row,
} from "./model";

export function workLabel(day: Day) {
  const work = day.work;
  if (!work) return "";
  if (work.minutes !== null) return "勤務 " + formatHours(work.minutes);
  return work.state === "working" ? "記録中" : work.state === "leave" ? "休暇" : "勤怠を確認";
}
export function DayDialog(props: DialogProps & { day: Day; initial?: string }) {
  const { data } = props;
  const [date, setDate] = useState(props.day.date);
  const day = data.days.find((d) => d.date === date)!;
  const [draft, setDraft] = useState(day.rows);
  const [selected, setSelected] = useState(props.initial ?? day.rows[0]?.key ?? "");
  const [row, setRow] = useState(day.rows.find((r) => r.key === selected) ?? blank);
  const [continuing, setContinuing] = useState(false);
  const [target, setTarget] = useState("");
  const [confirm, setConfirm] = useState<Day | null>(null);
  const [operation, setOperation] = useState<"move" | "copy" | null>(null);
  const locked = blocked(data, day);
  const current = draft.find((r) => r.key === selected);
  const editing = JSON.stringify(current ?? blank) !== JSON.stringify(row);
  const dirty = editing || JSON.stringify(day.rows) !== JSON.stringify(draft);
  const rows = editing ? [...draft.filter((r) => r.key !== selected), row] : draft;
  const recorded = total(rows);
  const remaining =
    day.work && day.work.minutes !== null
      ? hourDifference(day.work.minutes, recorded).remaining
      : undefined;
  const index = data.days.indexOf(day);
  const next = data.days.slice(index + 1).find((d) => !blocked(data, d));
  const item = (key: string) =>
    data.items.find((i) => i.key === key) ?? {
      title: "対象外",
      customerName: "",
      open: false,
      visible: false,
      key,
    };
  const before = previous(data, day);
  function select(nextRow: Row) {
    setSelected(nextRow.key);
    setRow(nextRow);
    setOperation(null);
    setTarget("");
  }
  function changeDay(nextDay: Day) {
    setDate(nextDay.date);
    setDraft(nextDay.rows);
    select(nextDay.rows[0] ?? blank);
  }
  function reload(calendar: HoursCalendar) {
    const latest = calendar.days.find((d) => d.date === date)!;
    const updated = latest.rows.filter(
      (r) => !day.rows.some((old) => old.key === r.key && !draft.some((d) => d.key === old.key)),
    );
    for (const draftRow of draft) {
      const original = day.rows.find((r) => r.key === draftRow.key);
      if (JSON.stringify(original) === JSON.stringify(draftRow)) continue;
      const index = updated.findIndex((r) => r.key === draftRow.key);
      if (index < 0) updated.push(draftRow);
      else updated[index] = draftRow;
    }
    setDraft(updated);
    if (!editing) select(updated.find((r) => r.key === selected) ?? blank);
  }
  function submit() {
    if (operation && current) {
      const destination = data.days.find((d) => d.date === target);
      if (!destination) return { error: "別の日を選んでください" };
      return {
        ...transfer(data, day, destination, current, operation === "copy"),
        message: operation === "copy" ? "工数を写しました" : "工数を移しました",
      };
    }
    if (rows.some((r) => r.key && !item(r.key).open && !day.rows.some((old) => old.key === r.key)))
      return { error: "対象外の案件・社内業務です" };
    const change = { ...day, rows };
    return {
      error: validate(change),
      days: [change],
      ...(continuing && next && { after: () => changeDay(next) }),
    };
  }
  return (
    <Dialog
      {...props}
      onReload={reload}
      title={
        <>
          {data.proxy?.name} {displayDate(day.date)}（
          {"日月火水木金土"[new Date(day.date).getUTCDay()]}） {locked}
        </>
      }
      dirty={dirty}
      submit={submit}
      disabled={!!locked || (!dirty && !operation)}
      saveLabel={operation === "move" ? "移す" : operation === "copy" ? "写す" : "保存"}
      actions={
        <div className="flex gap-2">
          {(["前へ", "次へ"] as const).map((name, i) => {
            const other = data.days[index + (i ? 1 : -1)];
            return (
              <Button
                className="min-h-11"
                key={name}
                disabled={!other}
                onClick={() => {
                  if (other) {
                    if (dirty) setConfirm(other);
                    else changeDay(other);
                  }
                }}
              >
                {name}
              </Button>
            );
          })}
        </div>
      }
      status={
        <>
          <p>
            記録 {formatHours(recorded)} {day.work && <> / {workLabel(day)}</>}{" "}
            {day.work && day.work.minutes !== null && (
              <span className="whitespace-nowrap">
                差 {formatHours(day.work.minutes - recorded)}
              </span>
            )}
          </p>
          {!locked && next && !operation && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                className="size-5"
                checked={continuing}
                onChange={(e) => setContinuing(e.target.checked)}
              />
              次の日も続けて入力
            </label>
          )}
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-2">
        <div className="min-w-0 space-y-2">
          {rows
            .filter((r) => r.key)
            .map((r) => (
              <button
                type="button"
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2 text-left aria-pressed:bg-surface-2"
                key={r.key}
                aria-pressed={row.key === r.key}
                disabled={editing && !row.key}
                onClick={() => {
                  setDraft(rows);
                  select(r);
                }}
              >
                <span>
                  {label(item(r.key))}
                  {r.note && <span className="block text-muted">{r.note}</span>}
                </span>
                <span className="shrink-0 tabular-nums">{formatHours(r.minutes)}</span>
              </button>
            ))}
          {!rows.some((r) => r.key) && <p className="text-muted">工数がありません</p>}
          {!locked && row.key && (
            <Button
              className="min-h-11"
              disabled={!!validate({ ...day, rows })}
              onClick={() => {
                setDraft(rows);
                select(blank);
              }}
            >
              工数を追加
            </Button>
          )}
          {!locked && !draft.length && !editing && before.length > 0 && (
            <Button
              className="min-h-11"
              onClick={() => {
                const copied = before;
                if (copied.length) {
                  setDraft(copied);
                  select(copied[0]!);
                }
              }}
            >
              前の日と同じ
            </Button>
          )}
        </div>
        {!locked && (
          <div className="min-w-0 space-y-3">
            <Fields
              key={date + selected}
              items={data.items.filter(
                (i) => !draft.some((r) => r.key === i.key && r.key !== selected),
              )}
              row={row}
              focus={!selected}
              change={(r) => {
                setRow(r);
                setOperation(null);
              }}
              {...(remaining !== undefined && { remaining })}
            />
            {current && (
              <Button
                className="min-h-11"
                onClick={() => {
                  const left = draft.filter((r) => r.key !== selected);
                  setDraft(left);
                  select(left[0] ?? blank);
                }}
              >
                削除
              </Button>
            )}
            {current && !dirty && (
              <div className="flex flex-wrap gap-2">
                {(["move", "copy"] as const).map((mode) => (
                  <Button
                    className="min-h-11"
                    key={mode}
                    aria-pressed={mode === operation}
                    onClick={() => setOperation(mode)}
                  >
                    {mode === "move" ? "別の日へ移す" : "別の日へ写す"}
                  </Button>
                ))}
                {operation && (
                  <Select
                    aria-label="日付"
                    className="min-h-11"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="">日付</option>
                    {data.days
                      .filter((d) => d !== day)
                      .map((d) => (
                        <option key={d.date} value={d.date}>
                          {displayDate(d.date)} {blocked(data, d)}
                        </option>
                      ))}
                  </Select>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={!!confirm}
        title="未保存の変更"
        confirmLabel="変更を破棄"
        buttonClassName="min-h-11"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) changeDay(confirm);
          setConfirm(null);
        }}
      />
    </Dialog>
  );
}
