import { useState } from "react";
import { formatHours, formatMonthDay } from "@niho-finance/ledger";
import { Button } from "@/components/ui/button";
import { Dialog, type DialogProps } from "./dialog";
import { Fields } from "./editor";
import { blank, blocked, bulk, type Allocation } from "./model";

export function BulkDialog(props: DialogProps) {
  const { data } = props;
  const period = data.days.filter((d) => d.inPeriod);
  const days = period.filter((d) => !blocked(data, d));
  const defaults = days.filter((d) => !d.off && !d.rows.length).map((d) => d.date);
  const [selected, setSelected] = useState(defaults);
  const [entries, setEntries] = useState<Allocation[]>([blank]);
  const percentage = entries.some((e) => e.percent !== undefined);
  const choices = days.filter((d) => !percentage || d.work?.minutes);
  const active = choices.filter((d) => selected.includes(d.date));
  const result = bulk(data, active, entries);
  const dirty =
    JSON.stringify(selected) !== JSON.stringify(defaults) ||
    JSON.stringify(entries) !== JSON.stringify([blank]);
  return (
    <Dialog
      {...props}
      title="まとめて登録"
      dirty={dirty}
      submit={() => result}
      disabled={!!result.error}
      saveLabel="登録"
      status={
        <p className="font-bold" role="status">
          {result.error || result.days.length + " 日・合計 " + formatHours(result.minutes)}
        </p>
      }
    >
      <Button className="min-h-11" onClick={() => setSelected(defaults)}>
        未入力の日を選ぶ
      </Button>
      <div className="grid grid-cols-7 gap-1 text-center text-sm">
        {Array.from("日月火水木金土").map((name) => (
          <span key={name}>{name}</span>
        ))}
        {period.map((d, i) => (
          <label
            key={d.date}
            style={i ? undefined : { gridColumnStart: new Date(d.date).getUTCDay() + 1 }}
            className={
              "flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg py-1 tabular-nums has-disabled:text-muted-2 md:flex-row md:gap-2 " +
              (d.off ? "bg-surface-2" : "")
            }
          >
            <input
              type="checkbox"
              className="size-5"
              disabled={!!blocked(data, d) || (percentage && !d.work?.minutes)}
              checked={active.includes(d)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, d.date]
                    : selected.filter((date) => date !== d.date),
                )
              }
            />
            {formatMonthDay(d.date)}
          </label>
        ))}
      </div>
      {entries.map((row, i) => (
        <div key={i} className="space-y-2 border-t border-border pt-3">
          <Fields
            items={data.items.filter(
              (item) => !entries.some((r, j) => j !== i && r.key === item.key),
            )}
            row={row}
            focus={i > 0}
            change={(next) => setEntries(entries.map((r, j) => (j === i ? next : r)))}
            percentage={data.attendance}
          />
          {entries.length > 1 && (
            <Button
              className="min-h-11"
              onClick={() => setEntries(entries.filter((_, j) => i !== j))}
            >
              削除
            </Button>
          )}
        </div>
      ))}
      <Button className="min-h-11" onClick={() => setEntries([...entries, blank])}>
        工数を追加
      </Button>
    </Dialog>
  );
}
