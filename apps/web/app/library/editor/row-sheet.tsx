"use client";

import type { LibrarySheet } from "@niho-finance/db/library-body";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { columnLetters, type CellLook } from "@/lib/library/office";
import {
  displayCell,
  misfit,
  normalizeCell,
  type SheetColumn,
  type SheetRow,
} from "@/lib/library/sheet";

/** One row from top to bottom, for phones (40-library §9.6). */
export function RowSheet({
  sheet,
  row,
  index,
  count,
  editable,
  look,
  onCell,
  onGo,
  onRemove,
  onClose,
}: {
  sheet: LibrarySheet;
  row: SheetRow;
  index: number;
  count: number;
  editable: boolean;
  look: (column: SheetColumn) => CellLook | undefined;
  onCell: (column: string, value: string) => void;
  onGo: (index: number) => void;
  onRemove: (() => void) | null;
  onClose: () => void;
}) {
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${index + 1} 行目`}
      footer={
        <div className="flex w-full items-center gap-2">
          <Button
            className="min-h-11"
            disabled={index === 0}
            onClick={() => onGo(index - 1)}
            aria-label="前の行"
          >
            ‹
          </Button>
          <Button
            className="min-h-11"
            disabled={index === count - 1}
            onClick={() => onGo(index + 1)}
            aria-label="次の行"
          >
            ›
          </Button>
          <span className="flex-1" />
          {onRemove ? (
            <Button variant="ghost" className="min-h-11" onClick={onRemove}>
              行を削除
            </Button>
          ) : null}
          <Button variant="primary" className="min-h-11" onClick={onClose}>
            閉じる
          </Button>
        </div>
      }
    >
      <div key={row.id} className="grid gap-4">
        {sheet.columns.map((column, place) => (
          <label key={column.id} className="block">
            <span className="mb-1 block text-[12px] font-bold text-muted">
              {column.name || columnLetters(place)}
            </span>
            <Cell
              column={column}
              value={row.cells[column.id] ?? ""}
              look={look(column)}
              editable={editable}
              onValue={(value) => onCell(column.id, value)}
            />
          </label>
        ))}
      </div>
    </Sheet>
  );
}

function Cell({
  column,
  value,
  look,
  editable,
  onValue,
}: {
  column: SheetColumn;
  value: string;
  look: CellLook | undefined;
  editable: boolean;
  onValue: (value: string) => void;
}) {
  if (!editable || look?.locked)
    return (
      <span
        className={`block min-h-6 whitespace-pre-wrap break-words ${look?.dim ? "text-muted" : ""}`}
      >
        {(look?.shown ?? displayCell(column.type, value)) || "—"}
      </span>
    );
  const kept = normalizeCell(column.type, value);
  if (column.type === "check" && !misfit(column, value))
    return (
      <input
        type="checkbox"
        checked={kept === "1"}
        onChange={(event) => onValue(event.currentTarget.checked ? "1" : "")}
        className="size-6 accent-primary"
      />
    );
  if (column.type === "select") {
    const options = new Set([...(column.options ?? []), ...(kept ? [kept] : [])]);
    return (
      <select
        value={kept}
        onChange={(event) => onValue(event.currentTarget.value)}
        className="control min-h-11"
      >
        <option value="">—</option>
        {[...options].map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    );
  }
  if (column.type === "date" && !misfit(column, value))
    return (
      <input
        type="date"
        value={kept}
        onChange={(event) => onValue(event.currentTarget.value)}
        className="control min-h-11"
      />
    );
  return (
    <textarea
      rows={column.type === "text" ? 2 : 1}
      inputMode={column.type === "number" ? "decimal" : undefined}
      defaultValue={value}
      onChange={(event) => onValue(event.currentTarget.value)}
      className="control min-h-11"
    />
  );
}
