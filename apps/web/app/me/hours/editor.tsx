import { useState, useId, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea, Select, FormField } from "@/components/ui/form";
import { label, type Allocation, type Item } from "./model";

/** 最近使った案件と担当の案件、社内業務、ほかの案件の順。 */
function rank(item: Item) {
  return item.key.startsWith("c:") ? 1 : item.visible ? 0 : 2;
}
function Picker({
  items,
  value,
  change,
  focus,
}: {
  items: Item[];
  value: string;
  change: (key: string) => void;
  focus: boolean;
}) {
  const id = useId();
  useEffect(() => {
    if (focus) document.getElementById(id)?.focus();
  }, [focus, id]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const selected = items.find((i) => i.key === value);
  const normalize = (s: string) => s.normalize("NFKC").toLocaleLowerCase("ja");
  const matches = items
    .filter((i) => i.open && normalize(label(i)).includes(normalize(query.trim())))
    .sort((a, b) => rank(a) - rank(b));
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) active.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, index]);
  function choose(item: Item) {
    change(item.key);
    setOpen(false);
    setQuery("");
  }
  return (
    <FormField label="案件・社内業務" htmlFor={id} required>
      <div
        className="min-w-0"
        onBlur={() => {
          setQuery("");
          setOpen(false);
        }}
      >
        <Input
          id={id}
          className="min-h-11"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={id + "-list"}
          aria-activedescendant={open && matches[index] ? id + "-" + index : undefined}
          autoComplete="off"
          value={open ? query : selected ? label(selected) : query}
          onFocus={() => {
            setOpen(true);
            setIndex(0);
            setQuery("");
          }}
          onClick={() => {
            setOpen(true);
            setIndex(0);
          }}
          onChange={(e) => {
            setOpen(true);
            setIndex(0);
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
              setOpen(false);
              return;
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              if (matches.length)
                setIndex(
                  open
                    ? (index + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length
                    : 0,
                );
            }
            if (e.key === "Enter" && open) {
              e.preventDefault();
              if (matches[index]) choose(matches[index]);
            }
          }}
        />
        {open && (
          <ul
            id={id + "-list"}
            role="listbox"
            aria-label="案件・社内業務"
            className="max-h-48 overflow-auto rounded-lg border border-border bg-surface"
          >
            {matches.map((item, i) => (
              <li
                key={item.key}
                id={id + "-" + i}
                ref={i === index ? active : null}
                role="option"
                aria-selected={value === item.key}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(item)}
                className={
                  "flex min-h-11 cursor-pointer items-center px-2 " +
                  (index === i ? "bg-surface-2" : "")
                }
              >
                {label(item)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </FormField>
  );
}
export function Fields({
  items,
  row,
  change,
  remaining,
  percentage,
  focus = false,
}: {
  items: Item[];
  row: Allocation;
  change: (row: Allocation) => void;
  remaining?: number;
  percentage?: boolean;
  /** Start in the search of the work, e.g. for an entry just added. */
  focus?: boolean;
}) {
  const id = useId();
  const hours = Math.floor(row.minutes / 60);
  const minutes = row.minutes % 60;
  const set = (minutes: number) => change({ ...row, minutes });
  return (
    <div className="min-w-0 space-y-3">
      <Picker
        items={items}
        value={row.key}
        change={(key) => change({ ...row, key })}
        focus={focus}
      />
      {percentage && (
        <Select
          aria-label="時間の決め方"
          className="min-h-11"
          value={row.percent === undefined ? "time" : "percent"}
          onChange={(e) =>
            change({
              key: row.key,
              note: row.note,
              minutes: 0,
              ...(e.target.value === "percent" ? { percent: 100 } : {}),
            })
          }
        >
          <option value="time">時間で決める</option>
          <option value="percent">勤務時間の割合で決める</option>
        </Select>
      )}
      {row.percent !== undefined ? (
        <FormField htmlFor={id + "-percent"} label="割合（％）" required>
          <Input
            type="number"
            className="min-h-11"
            id={id + "-percent"}
            min={1}
            max={100}
            value={row.percent}
            onChange={(e) => change({ ...row, percent: Number(e.target.value) })}
          />
        </FormField>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <FormField label="時間" htmlFor={id + "-hour"}>
              <Input
                id={id + "-hour"}
                type="number"
                className="min-h-11"
                min={0}
                max={24}
                value={hours}
                onChange={(e) =>
                  set(Math.max(0, Math.trunc(Number(e.target.value))) * 60 + minutes)
                }
              />
            </FormField>
            <FormField label="分" htmlFor={id + "-min"}>
              <Input
                id={id + "-min"}
                type="number"
                className="min-h-11"
                min={0}
                max={59}
                value={minutes}
                onChange={(e) => set(hours * 60 + Math.max(0, Math.trunc(Number(e.target.value))))}
              />
            </FormField>
          </div>
          <div className="flex flex-wrap gap-2">
            {[15, 30, 60].map((n) => (
              <Button key={n} className="min-h-11" size="sm" onClick={() => set(row.minutes + n)}>
                ＋{n === 60 ? "1 時間" : n + " 分"}
              </Button>
            ))}
            {remaining !== undefined && remaining > 0 && (
              <Button className="min-h-11" size="sm" onClick={() => set(row.minutes + remaining)}>
                残りを入れる
              </Button>
            )}
          </div>
        </>
      )}
      <FormField label="メモ" htmlFor={id + "-note"}>
        <Textarea
          id={id + "-note"}
          maxLength={200}
          value={row.note}
          onChange={(e) => change({ ...row, note: e.target.value })}
        />
      </FormField>
    </div>
  );
}
