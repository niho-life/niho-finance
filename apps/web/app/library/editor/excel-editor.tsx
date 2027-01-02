"use client";

import type { LibrarySheet } from "@niho-finance/db/library-body";
import type { ExcelSheet, OfficeBody } from "@niho-finance/office/types";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { excelCells, excelGrid, excelLook } from "@/lib/library/office";
import type { BodyHandle } from "./body-handle";
import type { FileEditorProps, FileHandle } from "./file-handle";
import { SheetGrid } from "./sheet-grid";

/** The sheets of an Excel file: the values can be written, and nothing else (40-library §10.2). */
export function ExcelEditor({
  name,
  body,
  editable,
  handle,
  onChange,
}: FileEditorProps & { body: Extract<OfficeBody, { kind: "excel" }> }) {
  const [active, setActive] = useState(body.sheets[0]?.id);
  // A sheet stays once it was opened, with what was written in it.
  const [opened, setOpened] = useState(() => new Set([active]));
  const parts = useRef(new Map<string, FileHandle>());

  useImperativeHandle(
    handle,
    () => ({
      read: () => {
        const cells = [...parts.current.values()].flatMap((part) => {
          const edit = part.read();
          return edit?.kind === "excel" ? edit.cells : [];
        });
        return cells.length ? { kind: "excel", cells } : null;
      },
      copy: async () => parts.current.get(active ?? "")?.copy(),
    }),
    [active],
  );

  return (
    <div>
      {body.sheets
        .filter((sheet) => opened.has(sheet.id))
        .map((sheet) => (
          <div
            key={sheet.id}
            id={`sheet-${sheet.id}`}
            role={body.sheets.length > 1 ? "tabpanel" : undefined}
            aria-label={sheet.name}
            hidden={sheet.id !== active}
          >
            <OneSheet
              name={`${name} ${sheet.name}`}
              sheet={sheet}
              editable={editable}
              onChange={onChange}
              handle={(part) => {
                if (part) parts.current.set(sheet.id, part);
                else parts.current.delete(sheet.id);
              }}
            />
          </div>
        ))}
      {body.sheets.length > 1 ? (
        <div role="tablist" aria-label="シート" className="mt-2 flex gap-1 overflow-x-auto text-sm">
          {body.sheets.map((sheet) => (
            <button
              key={sheet.id}
              type="button"
              role="tab"
              aria-selected={sheet.id === active}
              aria-controls={`sheet-${sheet.id}`}
              onClick={() => {
                setActive(sheet.id);
                setOpened((now) => new Set(now).add(sheet.id));
              }}
              className={`min-h-9 shrink-0 whitespace-nowrap rounded-lg px-3 max-md:min-h-11 ${
                sheet.id === active ? "bg-track font-bold" : "text-muted hover:bg-surface-2"
              }`}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      ) : null}
      {editable && body.formulas ? (
        <p className="mt-2 text-[13px] text-muted">式の結果は Excel で開くと新しくなります</p>
      ) : null}
    </div>
  );
}

function OneSheet({
  name,
  sheet,
  editable,
  handle,
  onChange,
}: {
  name: string;
  sheet: ExcelSheet;
  editable: boolean;
  handle: Ref<FileHandle>;
  onChange: () => void;
}) {
  const [first] = useState(() => excelGrid(sheet));
  const [file] = useState(() => ({ fixed: true, look: excelLook(sheet) }));
  const grid = useRef<BodyHandle>(null);
  useImperativeHandle(
    handle,
    () => ({
      read: () => {
        const now = grid.current?.read() as LibrarySheet | undefined;
        return now && now !== first
          ? { kind: "excel", cells: excelCells(sheet.id, first, now) }
          : null;
      },
      copy: async () => grid.current?.copy(),
    }),
    [first, sheet.id],
  );
  return (
    <>
      {editable && sheet.locked ? (
        <p className="mb-2 text-[13px] text-muted">保護されたシートのため、直せません</p>
      ) : null}
      <SheetGrid
        name={name}
        initial={first}
        editable={editable && !sheet.locked}
        file={file}
        handle={grid}
        onChange={onChange}
      />
    </>
  );
}
