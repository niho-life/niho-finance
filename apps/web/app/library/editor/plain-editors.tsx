"use client";

import type { LibrarySheet } from "@niho-finance/db/library-body";
import type { OfficeBody } from "@niho-finance/office/types";
import { useImperativeHandle, useRef, useState } from "react";
import { csvEdit, csvGrid, csvLook } from "@/lib/library/office";
import type { BodyHandle } from "./body-handle";
import type { FileEditorProps } from "./file-handle";
import { SheetGrid } from "./sheet-grid";

/** A CSV file in the same sheet as the others (40-library §10.3). */
export function CsvEditor({
  name,
  body,
  editable,
  handle,
  onChange,
}: FileEditorProps & { body: Extract<OfficeBody, { kind: "csv" }> }) {
  const [first] = useState(() => csvGrid(body.rows));
  const grid = useRef<BodyHandle>(null);
  useImperativeHandle(
    handle,
    () => ({
      read: () => {
        const now = grid.current?.read() as LibrarySheet | undefined;
        return now && now !== first ? csvEdit(first, now) : null;
      },
      copy: async () => grid.current?.copy(),
    }),
    [first],
  );
  return (
    <SheetGrid
      name={name}
      initial={first}
      editable={editable}
      file={{ fixed: false, look: csvLook(first) }}
      handle={grid}
      onChange={onChange}
    />
  );
}

export function TextEditor({
  name,
  body,
  editable,
  handle,
  onChange,
}: FileEditorProps & { body: Extract<OfficeBody, { kind: "text" }> }) {
  const [text, setText] = useState(body.text);
  useImperativeHandle(
    handle,
    () => ({
      read: () => (text === body.text ? null : { kind: "text", text }),
      copy: () => navigator.clipboard.writeText(text),
    }),
    [body.text, text],
  );
  const look =
    "block w-full whitespace-pre-wrap break-words rounded-card border border-border bg-surface px-4 py-3 font-mono text-[14px] leading-[1.8]";
  if (!editable) return <pre className={`min-h-40 ${look}`}>{text || "（中身はありません）"}</pre>;
  return (
    <textarea
      aria-label={`${name}の中身`}
      value={text}
      spellCheck={false}
      onChange={(event) => {
        setText(event.currentTarget.value);
        onChange();
      }}
      className={`min-h-[60dvh] field-sizing-content ${look}`}
    />
  );
}
