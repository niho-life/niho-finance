"use client";

import type { LibrarySheet, SheetColumnType } from "@niho-finance/db/library-body";
import { useId } from "react";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import {
  COLUMN_TYPES,
  MAX_COLUMNS,
  normalizeCell,
  type SheetColumn,
  type SheetFilter,
  type SheetSort,
} from "@/lib/library/sheet";
import { Popup, PopupItem } from "./popup";

/** Everything about one column: its name and type, the order and the filter of this person. */
export function ColumnPopup({
  sheet,
  column,
  at,
  editable,
  sort,
  filter,
  onSort,
  onFilter,
  onChange,
  onInsert,
  onMove,
  onRemove,
  onClose,
}: {
  sheet: LibrarySheet;
  column: SheetColumn;
  at: { left: number; top: number };
  editable: boolean;
  sort: SheetSort | null;
  filter: SheetFilter | undefined;
  onSort: (sort: SheetSort | null) => void;
  onFilter: (filter: SheetFilter | null) => void;
  onChange: (patch: Partial<Omit<SheetColumn, "id">>) => void;
  onInsert: (beside: 0 | 1) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const index = sheet.columns.findIndex((item) => item.id === column.id);
  const done = (run: () => void) => () => {
    run();
    onClose();
  };
  const choices =
    column.type === "check"
      ? ["1", ""]
      : column.type === "select"
        ? [
            ...new Set([
              ...(column.options ?? []),
              ...sheet.rows.map((row) => normalizeCell("select", row.cells[column.id] ?? "")),
            ]),
          ]
        : null;
  const chosen = filter && "values" in filter ? filter.values : null;

  function toggle(value: string) {
    if (!choices) return;
    const now = chosen ?? choices;
    const next = now.includes(value) ? now.filter((item) => item !== value) : [...now, value];
    onFilter(next.length === choices.length ? null : { column: column.id, values: next });
  }

  const sorted = (down: boolean) => sort?.column === column.id && sort.down === down;

  return (
    <Popup label={column.name || "列"} at={at} onClose={onClose}>
      {editable ? (
        <div className="mb-3 grid gap-3 border-b border-border pb-3">
          <FormField label="名前" htmlFor={`${id}-name`}>
            <Input
              id={`${id}-name`}
              defaultValue={column.name}
              maxLength={100}
              onBlur={(event) => {
                const name = event.currentTarget.value.trim();
                if (name !== column.name) onChange({ name });
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.currentTarget.blur();
                onClose();
              }}
            />
          </FormField>
          <FormField label="種類" htmlFor={`${id}-type`}>
            <Select
              id={`${id}-type`}
              value={column.type}
              onChange={(event) => onChange({ type: event.currentTarget.value as SheetColumnType })}
            >
              {COLUMN_TYPES.map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
          {column.type === "select" ? (
            <FormField label="選択肢（1 行に 1 つ）" htmlFor={`${id}-options`}>
              <Textarea
                id={`${id}-options`}
                key={(column.options ?? []).join("\n")}
                rows={4}
                defaultValue={(column.options ?? []).join("\n")}
                onBlur={(event) =>
                  onChange({
                    options: [
                      ...new Set(
                        event.currentTarget.value
                          .split("\n")
                          .map((option) => option.trim())
                          .filter(Boolean),
                      ),
                    ].slice(0, 50),
                  })
                }
              />
            </FormField>
          ) : null}
        </div>
      ) : null}
      <PopupItem
        onClick={done(() => onSort(sorted(false) ? null : { column: column.id, down: false }))}
      >
        {sorted(false) ? "並べ替えをやめる" : "小さい順に並べる"}
      </PopupItem>
      <PopupItem
        onClick={done(() => onSort(sorted(true) ? null : { column: column.id, down: true }))}
      >
        {sorted(true) ? "並べ替えをやめる" : "大きい順に並べる"}
      </PopupItem>
      <div className="my-2 border-y border-border py-3">
        {choices ? (
          <fieldset>
            <legend className="mb-1 px-2 text-[12px] font-bold text-muted">絞り込み</legend>
            {choices.map((value) => (
              <label
                key={value}
                className="flex min-h-8 items-center gap-2 rounded-lg px-2 hover:bg-surface-2 max-md:min-h-11"
              >
                <input
                  type="checkbox"
                  checked={(chosen ?? choices).includes(value)}
                  onChange={() => toggle(value)}
                  className="size-4 accent-primary"
                />
                <span className="truncate">
                  {column.type === "check"
                    ? value
                      ? "チェックあり"
                      : "チェックなし"
                    : value || "空"}
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          <FormField label="絞り込み" htmlFor={`${id}-filter`}>
            <Input
              id={`${id}-filter`}
              defaultValue={filter && "text" in filter ? filter.text : ""}
              placeholder="含まれる文字"
              onChange={(event) => {
                const text = event.currentTarget.value.trim();
                onFilter(text ? { column: column.id, text } : null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) onClose();
              }}
            />
          </FormField>
        )}
      </div>
      {editable ? (
        <>
          <PopupItem
            disabled={sheet.columns.length >= MAX_COLUMNS}
            onClick={done(() => onInsert(0))}
          >
            左に列を追加
          </PopupItem>
          <PopupItem
            disabled={sheet.columns.length >= MAX_COLUMNS}
            onClick={done(() => onInsert(1))}
          >
            右に列を追加
          </PopupItem>
          <PopupItem disabled={index <= 0} onClick={done(() => onMove(-1))}>
            左へ移動
          </PopupItem>
          <PopupItem disabled={index >= sheet.columns.length - 1} onClick={done(() => onMove(1))}>
            右へ移動
          </PopupItem>
          <PopupItem disabled={sheet.columns.length <= 1} onClick={done(onRemove)}>
            列を削除
          </PopupItem>
        </>
      ) : null}
    </Popup>
  );
}
