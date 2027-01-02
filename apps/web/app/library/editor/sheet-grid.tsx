"use client";

import type { LibrarySheet } from "@niho-finance/db/library-body";
import {
  useEffect,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { columnLetters, type CellLook } from "@/lib/library/office";
import {
  changeColumn,
  displayCell,
  insertColumn,
  insertRows,
  MAX_COLUMNS,
  MAX_ROWS,
  misfit,
  moveColumn,
  moveRows,
  normalizeCell,
  parseTsv,
  pasteCells,
  removeColumn,
  removeRows,
  setCells,
  toTsv,
  viewRows,
  type CellEdit,
  type SheetColumn,
  type SheetFilter,
  type SheetRow,
  type SheetSort,
} from "@/lib/library/sheet";
import type { BodyHandle } from "./body-handle";
import { ColumnPopup } from "./column-popup";
import { EditorIcon, ToolButton, type EditorIconName } from "./icons";
import { Popup, PopupItem } from "./popup";
import { RowSheet } from "./row-sheet";
import { useNarrow } from "./use-narrow";

const ROW = 36;
const HEAD = 38;
const SIDE = 48;
/** Rows drawn above and below the ones on the screen. */
const SPARE = 8;
/** Columns are drawn in steps of this width, so that a small move draws nothing again. */
const STEP = 240;

interface Cell {
  row: number;
  column: number;
}
type Panel = { at: { left: number; top: number } } & (
  { type: "column"; id: string } | { type: "row" | "choices" }
);

const TYPE_ICONS = {
  text: "text",
  number: "number",
  date: "calendar",
  check: "check",
  select: "select",
} satisfies Record<SheetColumn["type"], EditorIconName>;

/** The cells of a file (40-library §10): the columns are A, B, C and hold no type. */
export interface FileCells {
  /** No row and no column is added, moved or removed. */
  fixed: boolean;
  look?: (row: string, column: string, value: string) => CellLook | undefined;
}
const SHEET_LIMITS = { rows: MAX_ROWS, columns: MAX_COLUMNS };
const FILE_LIMITS = { rows: 20_000, columns: 300 };

const clamp = (value: number, last: number) => Math.max(0, Math.min(value, last));

/**
 * A sheet to read and to write (40-library §9.6). One text box follows the active cell and takes
 * every key: a Japanese conversion can start there without opening the cell first.
 */
export function SheetGrid({
  name,
  initial,
  editable,
  file,
  handle,
  onChange,
}: {
  name: string;
  initial: LibrarySheet;
  editable: boolean;
  file?: FileCells;
  handle?: Ref<BodyHandle>;
  onChange?: () => void;
}) {
  const toast = useToast();
  const narrow = useNarrow();
  const [history, setHistory] = useState<{
    past: LibrarySheet[];
    sheet: LibrarySheet;
    future: LibrarySheet[];
  }>({ past: [], sheet: initial, future: [] });
  const { sheet } = history;
  const [sort, setSort] = useState<SheetSort | null>(null);
  const [filters, setFilters] = useState<readonly SheetFilter[]>([]);
  const [active, setActive] = useState<Cell>({ row: 0, column: 0 });
  const [anchor, setAnchor] = useState<Cell>({ row: 0, column: 0 });
  /** The text being written into the active cell; null while only moving around. */
  const [draft, setDraft] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [resize, setResize] = useState<{ id: string; from: number; width: number } | null>(null);
  const [frame, setFrame] = useState({ first: 0, count: 40, left: 0, width: 2400 });
  const scroller = useRef<HTMLDivElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const day = useRef<HTMLInputElement>(null);
  /** The column a run of Tab began in: Enter goes back to it, one row down. */
  const home = useRef<number | null>(null);

  const rows = useMemo(() => viewRows(sheet, sort, filters), [sheet, sort, filters]);
  const columns = useMemo(
    () =>
      resize
        ? sheet.columns.map((item) =>
            item.id === resize.id ? { ...item, width: resize.width } : item,
          )
        : sheet.columns,
    [sheet.columns, resize],
  );
  const lefts = useMemo(() => {
    const result = [SIDE];
    for (const column of columns) result.push((result.at(-1) ?? 0) + column.width);
    return result;
  }, [columns]);
  const at: Cell = {
    row: clamp(active.row, rows.length - 1),
    column: clamp(active.column, columns.length - 1),
  };
  const from: Cell = {
    row: clamp(anchor.row, rows.length - 1),
    column: clamp(anchor.column, columns.length - 1),
  };
  const range = {
    top: Math.min(at.row, from.row),
    bottom: Math.max(at.row, from.row),
    left: Math.min(at.column, from.column),
    right: Math.max(at.column, from.column),
  };
  const column = columns[at.column];
  const row = rows[at.row];
  const value = column && row ? (row.cells[column.id] ?? "") : "";
  const many = range.top !== range.bottom || range.left !== range.right;
  const arranged = sort !== null || filters.length > 0;
  const limits = file ? FILE_LIMITS : SHEET_LIMITS;
  const fixed = file?.fixed === true;
  const grows = !fixed && !sort && !filters.length;
  const lookAt = (item: SheetRow, col: SheetColumn) =>
    file?.look?.(item.id, col.id, item.cells[col.id] ?? "");
  const locked = row && column ? lookAt(row, column)?.locked : undefined;
  const allowed = (edit: CellEdit) => !file?.look?.(edit.row, edit.column, "")?.locked;

  /** The sheet with what is being typed in the active cell. */
  const typed = useCallback(
    () =>
      draft !== null && row && column
        ? setCells(sheet, [{ row: row.id, column: column.id, value: draft }])
        : sheet,
    [sheet, draft, row, column],
  );

  useImperativeHandle(
    handle,
    () => ({
      read: typed,
      copy: () => {
        const current = typed();
        return navigator.clipboard.writeText(toTsv(current.rows, current.columns));
      },
    }),
    [typed],
  );

  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else onChange?.();
    // The active cell is part of the sheet while it is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, draft]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () =>
      setFrame((now) => ({
        ...now,
        count: Math.ceil(element.clientHeight / ROW),
        width: element.clientWidth,
      }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  function apply(next: LibrarySheet) {
    if (next === sheet) return;
    setHistory(({ past, sheet: now }) => ({
      past: [...past.slice(-99), now],
      sheet: next,
      future: [],
    }));
  }
  function undo() {
    setHistory((now) => {
      const back = now.past.at(-1);
      return back
        ? { past: now.past.slice(0, -1), sheet: back, future: [now.sheet, ...now.future] }
        : now;
    });
  }
  function redo() {
    setHistory((now) => {
      const [next, ...rest] = now.future;
      return next ? { past: [...now.past, now.sheet], sheet: next, future: rest } : now;
    });
  }

  /** Keeps the cell on the screen: the head and the numbers on the left cover the edges. */
  function reveal(cell: Cell) {
    const view = scroller.current;
    if (!view) return;
    const top = HEAD + cell.row * ROW;
    const left = lefts[cell.column] ?? 0;
    const right = lefts[cell.column + 1] ?? left;
    if (top - HEAD < view.scrollTop) view.scrollTop = top - HEAD;
    else if (top + ROW > view.scrollTop + view.clientHeight)
      view.scrollTop = top + ROW - view.clientHeight;
    if (left - SIDE < view.scrollLeft) view.scrollLeft = left - SIDE;
    else if (right > view.scrollLeft + view.clientWidth)
      view.scrollLeft = Math.min(left - SIDE, right - view.clientWidth);
  }
  function go(cell: Cell, extend = false) {
    const next = {
      row: clamp(cell.row, rows.length - 1),
      column: clamp(cell.column, columns.length - 1),
    };
    home.current = null;
    setActive(next);
    if (!extend) setAnchor(next);
    reveal(next);
    box.current?.focus({ preventScroll: true });
  }

  /** The sheet with what is being typed in it. */
  function typed() {
    return draft !== null && row && column && !locked
      ? setCells(sheet, [{ row: row.id, column: column.id, value: draft }])
      : sheet;
  }
  function commit() {
    setDraft(null);
    apply(typed());
  }
  /** Writes the cells that may be written, and says how many may not. */
  function put(edits: readonly CellEdit[]) {
    const kept = edits.filter(allowed);
    apply(setCells(sheet, kept));
    tellLocked(edits.length - kept.length);
  }
  function tellLocked(count: number) {
    if (count) toast(`直せないセルが ${count} 個あり、元のままです`);
  }
  function write(text: string) {
    if (row && column) put([{ row: row.id, column: column.id, value: text }]);
  }
  function edit() {
    if (!editable || !row || !column) return;
    if (locked) return toast(locked);
    if (column.type === "check" && !misfit(column, value))
      return write(normalizeCell("check", value) ? "" : "1");
    if (column.type === "select") return choices();
    setDraft(value);
  }
  function choices() {
    const place = box.current?.getBoundingClientRect();
    if (place) setPanel({ type: "choices", at: { left: place.left, top: place.top + ROW } });
  }

  const selectedRows = () => rows.slice(range.top, range.bottom + 1);
  const selectedColumns = () => columns.slice(range.left, range.right + 1);
  function fill(text: string) {
    put(
      selectedRows().flatMap((item) =>
        selectedColumns().map((col) => ({ row: item.id, column: col.id, value: text })),
      ),
    );
  }

  function tab(by: 1 | -1) {
    const next = at.row * columns.length + at.column + by;
    if (next < 0 || next >= rows.length * columns.length) return false;
    const to = { row: Math.floor(next / columns.length), column: next % columns.length };
    const began = to.row === at.row ? (home.current ?? at.column) : 0;
    go(to);
    home.current = began;
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const command = event.metaKey || event.ctrlKey;
    if (draft !== null) {
      if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
        const column = home.current ?? at.column;
        if (at.row === rows.length - 1 && grows) addRow(column);
        else {
          commit();
          go({ row: at.row + 1, column });
        }
      } else if (event.key === "Tab") {
        const last = at.row === rows.length - 1 && at.column === columns.length - 1;
        if (last && !event.shiftKey && grows) addRow(0);
        else {
          commit();
          tab(event.shiftKey ? -1 : 1);
        }
      } else if (event.key === "Escape") setDraft(null);
      else return;
      event.preventDefault();
      return;
    }
    const page = Math.max(1, frame.count - 2);
    const steps: Record<string, [number, number]> = {
      ArrowUp: [command ? -rows.length : -1, 0],
      ArrowDown: [command ? rows.length : 1, 0],
      ArrowLeft: [0, command ? -columns.length : -1],
      ArrowRight: [0, command ? columns.length : 1],
      PageUp: [-page, 0],
      PageDown: [page, 0],
      Home: [0, -columns.length],
      End: [0, columns.length],
    };
    const step = steps[event.key];
    if (step) go({ row: at.row + step[0], column: at.column + step[1] }, event.shiftKey);
    else if (event.key === "Tab") {
      // At the end of the sheet Tab leaves it, so that a keyboard never gets stuck.
      if (!tab(event.shiftKey ? -1 : 1)) return;
    } else if (command && event.key.toLowerCase() === "a") {
      setAnchor({ row: 0, column: 0 });
      setActive({ row: rows.length - 1, column: columns.length - 1 });
    } else if (editable && command && event.key.toLowerCase() === "z")
      (event.shiftKey ? redo : undo)();
    else if (editable && command && event.key.toLowerCase() === "y") redo();
    else if (editable && (event.key === "Delete" || event.key === "Backspace")) fill("");
    else if (event.key === "Enter" || event.key === "F2") edit();
    else if (event.key === " " && column?.type === "check") edit();
    else if (locked && !command && event.key.length === 1) edit();
    else return;
    event.preventDefault();
  }

  function cellAt(event: PointerEvent): Cell | null {
    const area = plane.current?.getBoundingClientRect();
    if (!area) return null;
    const x = event.clientX - area.left;
    const down = Math.floor((event.clientY - area.top - HEAD) / ROW);
    const right = lefts.filter((left) => left <= x).length - 1;
    return down < 0 || right < 0 ? null : { row: down, column: right };
  }
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (
      event.button !== 0 ||
      narrow ||
      (event.target as HTMLElement).closest("button,textarea,input")
    )
      return;
    const cell = cellAt(event);
    if (!cell || cell.row >= rows.length || cell.column >= columns.length) return;
    event.preventDefault();
    commit();
    const again = cell.row === at.row && cell.column === at.column && !many;
    go(cell, event.shiftKey);
    if (event.shiftKey || !editable) return;
    const type = columns[cell.column]?.type;
    const target = rows[cell.row];
    if (type === "check" && target && (event.target as HTMLElement).closest("[data-check]")) {
      const id = columns[cell.column]?.id ?? "";
      const now = normalizeCell("check", target.cells[id] ?? "");
      put([{ row: target.id, column: id, value: now ? "" : "1" }]);
    } else if (type === "select" && again) choices();
  }

  function paste(text: string) {
    if (!text) return;
    const values = parseTsv(text);
    const [single] = values;
    if (many && values.length === 1 && single?.length === 1) {
      // One value fills the whole selection.
      return fill(single[0] ?? "");
    }
    const { sheet: next, dropped } = pasteCells(
      sheet,
      rows,
      { row: range.top, column: range.left },
      values,
      fixed ? null : limits,
      allowed,
    );
    apply(next);
    tellLocked(dropped.cells);
    setAnchor({ row: range.top, column: range.left });
    setActive({
      row: range.top + values.length - 1,
      column: range.left + Math.max(...values.map((cells) => cells.length)) - 1,
    });
    if (dropped.rows || dropped.columns)
      toast(
        `${
          fixed
            ? "行と列は足せません"
            : `${limits.rows.toLocaleString("ja-JP")} 行・${limits.columns} 列までです`
        }。はみ出した${[
          dropped.rows ? ` ${dropped.rows} 行` : "",
          dropped.columns ? ` ${dropped.columns} 列` : "",
        ]
          .filter(Boolean)
          .join("と")}は入れていません`,
      );
  }

  function addRow(column = 0) {
    const now = typed();
    const next = insertRows(now, now.rows.length, 1, limits);
    setDraft(null);
    apply(next);
    if (next === now) return toast(`${limits.rows.toLocaleString("ja-JP")} 行までです`);
    home.current = null;
    if (narrow) setOpen(rows.length);
    else {
      const cell = { row: rows.length, column };
      setActive(cell);
      setAnchor(cell);
      requestAnimationFrame(() => {
        scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
        box.current?.focus({ preventScroll: true });
      });
    }
  }
  function addColumn(index: number) {
    const now = typed();
    const next = insertColumn(now, index, limits);
    setDraft(null);
    apply(next);
    if (next === now) toast(`${limits.columns} 列までです`);
  }

  const drawn = rows.slice(
    Math.max(0, frame.first - SPARE),
    Math.min(rows.length, frame.first + frame.count + SPARE),
  );
  const start = Math.max(0, frame.first - SPARE);
  const drawnColumns = columns.flatMap((item, index) =>
    (lefts[index + 1] ?? 0) > frame.left && (lefts[index] ?? 0) < frame.left + frame.width + STEP
      ? [{ item, index }]
      : [],
  );
  const gap = (lefts[drawnColumns[0]?.index ?? 0] ?? SIDE) - SIDE;
  const width = lefts.at(-1) ?? 0;
  const height = HEAD + rows.length * ROW;
  const picked = panel?.type === "column" && sheet.columns.find((item) => item.id === panel.id);
  const chosen = new Set(selectedRows().map((item) => item.id));
  const shownRow = open === null ? undefined : rows[open];

  return (
    <div>
      {editable || filters.length || sort ? (
        <div className="mb-2 flex flex-wrap items-center gap-1">
          {editable ? (
            <>
              {fixed ? null : (
                <>
                  <Button size="sm" className="max-md:min-h-11" onClick={() => addRow()}>
                    行を追加
                  </Button>
                  <Button
                    size="sm"
                    className="max-md:min-h-11"
                    onClick={() => addColumn(sheet.columns.length)}
                  >
                    列を追加
                  </Button>
                </>
              )}
              <ToolButton
                icon="undo"
                label="元に戻す"
                disabled={!history.past.length}
                onClick={undo}
              />
              <ToolButton
                icon="redo"
                label="やり直す"
                disabled={!history.future.length}
                onClick={redo}
              />
            </>
          ) : null}
          {filters.map((filter) => {
            const label = sheet.columns.find((item) => item.id === filter.column)?.name ?? "";
            return (
              <Button
                key={filter.column}
                size="sm"
                variant="ghost"
                className="max-md:min-h-11"
                onClick={() => setFilters(filters.filter((item) => item !== filter))}
              >
                <EditorIcon name="filter" className="size-4" />
                {label}の絞り込みを外す
              </Button>
            );
          })}
          {fixed ? null : (
            <span className="num ml-auto text-[12px] text-muted" aria-live="polite">
              {filters.length ? `${rows.length} / ${sheet.rows.length} 行` : `${rows.length} 行`}
            </span>
          )}
        </div>
      ) : null}
      <div
        ref={scroller}
        role="grid"
        aria-label={name}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length}
        onScroll={(event) => {
          const first = Math.floor(event.currentTarget.scrollTop / ROW);
          const left = Math.floor(event.currentTarget.scrollLeft / STEP) * STEP;
          setFrame((now) =>
            now.first === first && now.left === left ? now : { ...now, first, left },
          );
        }}
        className={`min-h-40 overflow-auto rounded-card border border-border text-sm ${
          file ? "max-h-[calc(100dvh-14rem)]" : "max-h-[calc(100dvh-11rem)]"
        }`}
      >
        <div
          ref={plane}
          className="relative select-none"
          style={{ width, height }}
          onPointerDown={onPointerDown}
          onPointerMove={(event) => {
            if (event.buttons !== 1 || narrow || draft !== null || resize) return;
            const cell = cellAt(event);
            if (!cell || (event.target as HTMLElement).closest("button,input")) return;
            const next = {
              row: clamp(cell.row, rows.length - 1),
              column: clamp(cell.column, columns.length - 1),
            };
            if (next.row !== at.row || next.column !== at.column) setActive(next);
          }}
          onDoubleClick={(event) => {
            if (!narrow && !(event.target as HTMLElement).closest("button,[data-check]")) edit();
          }}
        >
          <div
            role="row"
            aria-rowindex={1}
            className="sticky top-0 z-20 flex bg-surface-2 font-bold"
            style={{ height: HEAD }}
          >
            <span
              className="sticky left-0 z-10 shrink-0 border-b border-r border-border bg-surface-2"
              style={{ width: SIDE }}
            />
            {gap ? <span className="shrink-0" style={{ width: gap }} /> : null}
            {drawnColumns.map(({ item, index }) => (
              <div
                key={item.id}
                role="columnheader"
                aria-colindex={index + 1}
                aria-sort={
                  sort?.column === item.id ? (sort.down ? "descending" : "ascending") : undefined
                }
                className="relative shrink-0 border-b border-r border-border"
                style={{ width: item.width }}
              >
                <button
                  type="button"
                  aria-haspopup="dialog"
                  disabled={file && (fixed || !editable)}
                  onClick={(event) => {
                    commit();
                    const place = event.currentTarget.getBoundingClientRect();
                    setPanel({
                      type: "column",
                      id: item.id,
                      at: { left: place.left, top: place.bottom + 2 },
                    });
                  }}
                  className={`flex h-full w-full items-center gap-1.5 px-2.5 text-[13px] enabled:hover:bg-black/5 ${
                    file ? "justify-center font-normal text-muted" : "text-left"
                  }`}
                >
                  {file ? null : (
                    <EditorIcon name={TYPE_ICONS[item.type]} className="size-3.5 text-muted" />
                  )}
                  <span className="truncate">{item.name || columnLetters(index)}</span>
                  {sort?.column === item.id ? (
                    <span aria-hidden="true">{sort.down ? "↓" : "↑"}</span>
                  ) : null}
                  {filters.some((filter) => filter.column === item.id) ? (
                    <EditorIcon name="filter" className="size-3.5 text-primary-ink" />
                  ) : null}
                </button>
                {editable && !file ? (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none hover:bg-primary/40 max-md:hidden"
                    onPointerDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      event.currentTarget.setPointerCapture(event.pointerId);
                      setResize({
                        id: item.id,
                        from: event.clientX - item.width,
                        width: item.width,
                      });
                    }}
                    onPointerMove={(event) => {
                      if (resize)
                        setResize({
                          ...resize,
                          width: Math.max(
                            60,
                            Math.min(600, Math.round(event.clientX - resize.from)),
                          ),
                        });
                    }}
                    onPointerUp={() => {
                      if (!resize) return;
                      const { id, width: next } = resize;
                      setResize(null);
                      if (next !== sheet.columns.find((col) => col.id === id)?.width)
                        apply(changeColumn(sheet, id, { width: next }));
                    }}
                    onPointerCancel={() => setResize(null)}
                  />
                ) : null}
              </div>
            ))}
          </div>
          {drawn.map((item, offset) => {
            const index = start + offset;
            const inside = focused && index >= range.top && index <= range.bottom;
            return (
              <div
                key={item.id}
                role="row"
                aria-rowindex={index + 2}
                className="absolute left-0 flex"
                style={{ top: HEAD + index * ROW, height: ROW }}
                onClick={narrow ? () => setOpen(index) : undefined}
              >
                <button
                  type="button"
                  aria-label={`${index + 1} 行目`}
                  aria-haspopup="dialog"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (narrow) return setOpen(index);
                    commit();
                    if (index < range.top || index > range.bottom) {
                      setAnchor({ row: index, column: 0 });
                      setActive({ row: index, column: columns.length - 1 });
                    }
                    if (!editable || fixed) return;
                    const place = event.currentTarget.getBoundingClientRect();
                    setPanel({ type: "row", at: { left: place.right + 2, top: place.top } });
                  }}
                  className={`num sticky left-0 z-10 shrink-0 border-b border-r border-border text-[12px] text-muted hover:bg-black/5 ${inside ? "bg-primary-soft" : "bg-surface"}`}
                  style={{ width: SIDE }}
                >
                  {index + 1}
                </button>
                {gap ? <span className="shrink-0" style={{ width: gap }} /> : null}
                {drawnColumns.map(({ item: col, index: right }) => (
                  <CellView
                    key={col.id}
                    column={col}
                    row={item}
                    look={lookAt(item, col)}
                    index={right}
                    selected={inside && right >= range.left && right <= range.right}
                  />
                ))}
              </div>
            );
          })}
          {row && column && !narrow ? (
            <>
              <textarea
                ref={box}
                value={draft ?? ""}
                readOnly={!editable || locked !== undefined}
                aria-label={`${at.row + 1} 行目 ${column.name || columnLetters(at.column)}: ${displayCell(column.type, value) || "空"}`}
                spellCheck={false}
                onFocus={() => setFocused(true)}
                onBlur={() => {
                  setFocused(false);
                  commit();
                }}
                onCompositionStart={() => {
                  if (draft === null && !locked) setDraft("");
                }}
                onChange={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={onKeyDown}
                onCopy={(event) => {
                  if (draft !== null) return;
                  event.clipboardData.setData(
                    "text/plain",
                    toTsv(selectedRows(), selectedColumns()),
                  );
                  event.preventDefault();
                }}
                onCut={(event) => {
                  if (draft !== null) return;
                  event.clipboardData.setData(
                    "text/plain",
                    toTsv(selectedRows(), selectedColumns()),
                  );
                  event.preventDefault();
                  if (editable) fill("");
                }}
                onPaste={(event) => {
                  if (draft !== null || !editable) return;
                  event.preventDefault();
                  paste(event.clipboardData.getData("text/plain"));
                }}
                className={`absolute z-[5] resize-none overflow-hidden bg-surface px-2.5 py-[7px] text-sm leading-[20px] outline-2 -outline-offset-1 outline-primary field-sizing-content ${
                  draft === null ? "pointer-events-none opacity-0" : "shadow-float"
                }`}
                style={{
                  left: lefts[at.column],
                  top: HEAD + at.row * ROW,
                  width: column.width,
                  minHeight: ROW,
                }}
              />
              {focused && draft === null ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute z-[4] border-2 border-primary"
                  style={{
                    left: lefts[at.column],
                    top: HEAD + at.row * ROW,
                    width: column.width,
                    height: ROW,
                  }}
                />
              ) : null}
              {editable && focused && column.type === "date" ? (
                <span
                  className="absolute z-[6]"
                  style={{
                    left: (lefts[at.column + 1] ?? 0) - 30,
                    top: HEAD + at.row * ROW + 4,
                  }}
                >
                  <button
                    type="button"
                    aria-label="日付を選ぶ"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => day.current?.showPicker()}
                    className="grid size-7 place-items-center rounded-md bg-surface text-muted hover:bg-surface-2"
                  >
                    <EditorIcon name="calendar" className="size-4" />
                  </button>
                  <input
                    ref={day}
                    type="date"
                    tabIndex={-1}
                    aria-hidden="true"
                    value={misfit(column, value) ? "" : normalizeCell("date", value)}
                    onChange={(event) => {
                      setDraft(null);
                      write(event.currentTarget.value);
                    }}
                    className="pointer-events-none absolute inset-0 opacity-0"
                  />
                </span>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      {rows.length ? null : (
        <p className="py-6 text-center text-sm text-muted">
          {filters.length ? "絞り込みに合う行はありません" : "行はまだありません"}
        </p>
      )}
      {picked && panel && file ? (
        <FileColumnPopup
          letters={columnLetters(sheet.columns.indexOf(picked))}
          at={panel.at}
          first={picked === sheet.columns[0]}
          last={picked === sheet.columns.at(-1)}
          onInsert={(beside) => addColumn(sheet.columns.indexOf(picked) + beside)}
          onMove={(by) => apply(moveColumn(sheet, picked.id, by))}
          onRemove={() => apply(removeColumn(sheet, picked.id))}
          onClose={() => setPanel(null)}
        />
      ) : picked && panel ? (
        <ColumnPopup
          sheet={sheet}
          column={picked}
          at={panel.at}
          editable={editable}
          sort={sort}
          filter={filters.find((filter) => filter.column === picked.id)}
          onSort={setSort}
          onFilter={(filter) =>
            setFilters([
              ...filters.filter((item) => item.column !== picked.id),
              ...(filter ? [filter] : []),
            ])
          }
          onChange={(patch) => apply(changeColumn(sheet, picked.id, patch))}
          onInsert={(beside) =>
            addColumn(sheet.columns.findIndex((item) => item.id === picked.id) + beside)
          }
          onMove={(by) => apply(moveColumn(sheet, picked.id, by))}
          onRemove={() => {
            apply(removeColumn(sheet, picked.id));
            setFilters(filters.filter((item) => item.column !== picked.id));
            if (sort?.column === picked.id) setSort(null);
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel?.type === "row" ? (
        <RowPopup
          count={chosen.size}
          at={panel.at}
          arranged={arranged}
          onInsert={(beside) => {
            const edge = rows[beside ? range.bottom : range.top];
            const index = sheet.rows.findIndex((item) => item.id === edge?.id);
            apply(insertRows(sheet, index + beside, 1, limits));
          }}
          onMove={(by) => {
            apply(moveRows(sheet, chosen, by));
            setAnchor({ ...from, row: from.row + by });
            setActive({ ...at, row: at.row + by });
          }}
          onRemove={() => apply(removeRows(sheet, chosen))}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel?.type === "choices" && column ? (
        <Popup label={column.name} at={panel.at} onClose={() => setPanel(null)}>
          {["", ...(column.options ?? [])].map((option) => (
            <PopupItem
              key={option}
              onClick={() => {
                write(option);
                setPanel(null);
                box.current?.focus({ preventScroll: true });
              }}
            >
              <span className="w-5">{option === normalizeCell("select", value) ? "✓" : ""}</span>
              {option || "（空にする）"}
            </PopupItem>
          ))}
        </Popup>
      ) : null}
      {shownRow && open !== null ? (
        <RowSheet
          sheet={sheet}
          row={shownRow}
          index={open}
          count={rows.length}
          editable={editable}
          look={(col) => lookAt(shownRow, col)}
          onCell={(id, text) => put([{ row: shownRow.id, column: id, value: text }])}
          onGo={setOpen}
          onRemove={
            editable && !fixed
              ? () => {
                  apply(removeRows(sheet, new Set([shownRow.id])));
                  setOpen(null);
                }
              : null
          }
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function CellView({
  column,
  row,
  look,
  index,
  selected,
}: {
  column: SheetColumn;
  row: SheetRow;
  look: CellLook | undefined;
  index: number;
  selected: boolean;
}) {
  const value = row.cells[column.id] ?? "";
  const wrong = misfit(column, value);
  const check = column.type === "check" && !wrong;
  const shown = look?.shown ?? displayCell(column.type, value);
  const align = look?.align ?? (column.type === "number" && !wrong ? "right" : undefined);
  return (
    <div
      role="gridcell"
      aria-colindex={index + 1}
      aria-selected={selected}
      title={shown.length > 12 ? shown : undefined}
      className={`flex shrink-0 items-center border-b border-r border-border px-2.5 ${
        align === "right" ? "num justify-end" : ""
      } ${check || align === "center" ? "justify-center" : ""} ${look?.dim ? "text-muted" : ""} ${selected ? "bg-primary-soft" : ""}`}
      style={{ width: column.width }}
    >
      {check ? (
        <span
          data-check
          role="img"
          aria-label={shown ? "チェックあり" : "チェックなし"}
          className={`grid size-[18px] place-items-center rounded border text-[12px] font-bold text-white ${
            shown ? "border-primary bg-primary" : "border-border-2 bg-surface"
          }`}
        >
          {shown ? "✓" : ""}
        </span>
      ) : column.type === "select" && value ? (
        <span className="truncate rounded-md bg-track px-2 py-0.5 text-[13px]">{shown}</span>
      ) : (
        <span className="truncate">{shown}</span>
      )}
    </div>
  );
}

/** A column of a CSV file has a place and nothing else. */
function FileColumnPopup({
  letters,
  at,
  first,
  last,
  onInsert,
  onMove,
  onRemove,
  onClose,
}: {
  letters: string;
  at: { left: number; top: number };
  first: boolean;
  last: boolean;
  onInsert: (beside: 0 | 1) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const done = (run: () => void) => () => {
    run();
    onClose();
  };
  return (
    <Popup label={`${letters} 列`} at={at} onClose={onClose}>
      <PopupItem onClick={done(() => onInsert(0))}>左に列を追加</PopupItem>
      <PopupItem onClick={done(() => onInsert(1))}>右に列を追加</PopupItem>
      <PopupItem disabled={first} onClick={done(() => onMove(-1))}>
        左へ移動
      </PopupItem>
      <PopupItem disabled={last} onClick={done(() => onMove(1))}>
        右へ移動
      </PopupItem>
      <PopupItem disabled={first && last} onClick={done(onRemove)}>
        列を削除
      </PopupItem>
    </Popup>
  );
}

function RowPopup({
  count,
  at,
  arranged,
  onInsert,
  onMove,
  onRemove,
  onClose,
}: {
  count: number;
  at: { left: number; top: number };
  /** Sorted or filtered: the places on the screen are not the places in the sheet. */
  arranged: boolean;
  onInsert: (beside: 0 | 1) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const done = (run: () => void) => () => {
    run();
    onClose();
  };
  return (
    <Popup label="行" at={at} onClose={onClose}>
      <PopupItem disabled={arranged} onClick={done(() => onInsert(0))}>
        上に行を追加
      </PopupItem>
      <PopupItem disabled={arranged} onClick={done(() => onInsert(1))}>
        下に行を追加
      </PopupItem>
      <PopupItem disabled={arranged} onClick={done(() => onMove(-1))}>
        上へ移動
      </PopupItem>
      <PopupItem disabled={arranged} onClick={done(() => onMove(1))}>
        下へ移動
      </PopupItem>
      <PopupItem onClick={done(onRemove)}>
        {count > 1 ? `選んだ ${count} 行を削除` : "行を削除"}
      </PopupItem>
      {arranged ? (
        <p className="px-2 pt-2 text-[12px] text-muted">並べ替えと絞り込みを外すと、行を足せます</p>
      ) : null}
    </Popup>
  );
}
