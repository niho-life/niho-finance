"use client";

import { useId, useState, type DragEvent } from "react";

const ACCEPT = ".csv,.txt,text/csv,text/plain";
export function DropZone({
  onFiles,
  title = "明細のファイルをここにドロップ",
  hint = "またはクリックして選ぶ（.csv・.txt、複数可）",
  multiple = true,
}: {
  onFiles: (files: File[]) => void;
  title?: string;
  hint?: string;
  multiple?: boolean;
}) {
  const id = useId();
  const [dragging, setDragging] = useState(false);

  function drop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    onFiles(Array.from(event.dataTransfer.files));
  }

  const frame = [
    "flex cursor-pointer rounded-card border border-dashed transition-colors",
    "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary",
    dragging ? "border-primary bg-primary-soft" : "border-border-2 hover:bg-black/[0.02]",
  ].join(" ");

  return (
    <div className="flex flex-col gap-1.5">
      <label
        htmlFor={id}
        className={`${frame} min-h-36 flex-col items-center justify-center gap-1.5 px-4 py-6 text-center`}
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(event) => {
          // Moving over the label's own text is not leaving it.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={drop}
      >
        <input
          id={id}
          type="file"
          multiple={multiple}
          accept={ACCEPT}
          className="sr-only"
          onChange={(event) => {
            const chosen = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            onFiles(chosen);
          }}
        />
        <span className="text-[15px] font-bold">{title}</span>
        <span className="text-[13px] text-muted">{hint}</span>
      </label>
    </div>
  );
}
