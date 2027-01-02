"use client";

import { useId, useState, type DragEvent } from "react";
import { NavIcon } from "@/components/app-shell/icons";
import { Button } from "@/components/ui/button";
import { uploadDocument, type UploadState } from "@/lib/documents/upload-client";

export type ContractFile = { id: string; name: string };
type Sending = { key: number; name: string; state: UploadState | "waiting"; error?: string };

const ACCEPT = "application/pdf,.pdf,image/*,.heic,.heif";
const STATES = {
  waiting: "待機中",
  hashing: "計算中",
  uploading: "送信中",
  registering: "登録中",
} as const;

/** The files of a contract: each is stored as evidence as soon as it is chosen. */
export function ContractFiles({
  files,
  onAdd,
  onRemove,
  onBusy,
}: {
  files: readonly ContractFile[];
  onAdd: (file: ContractFile) => void;
  onRemove: (id: string) => void;
  onBusy: (busy: boolean) => void;
}) {
  const id = useId();
  const [sending, setSending] = useState<readonly Sending[]>([]);
  const [dragging, setDragging] = useState(false);
  const busy = sending.some(({ error }) => !error);

  async function add(chosen: readonly File[]) {
    if (!chosen.length || busy) return;
    const rows = chosen.map((file, index) => ({ file, key: Date.now() + index }));
    setSending(rows.map(({ file, key }) => ({ key, name: file.name, state: "waiting" })));
    onBusy(true);
    for (const { file, key } of rows) {
      const result = await uploadDocument(file, {
        source: "upload",
        kind: "contract",
        onState: (state) =>
          setSending((list) => list.map((row) => (row.key === key ? { ...row, state } : row))),
      });
      if (result.outcome === "error") {
        setSending((list) =>
          list.map((row) => (row.key === key ? { ...row, error: result.message } : row)),
        );
        continue;
      }
      setSending((list) => list.filter((row) => row.key !== key));
      onAdd({ id: result.documentId, name: file.name });
    }
    onBusy(false);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void add([...event.dataTransfer.files]);
  }

  return (
    <div className="grid gap-2">
      <label
        htmlFor={id}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
        className={`flex items-center gap-3 rounded-card border border-dashed px-4 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary ${
          files.length ? "min-h-11 py-2" : "min-h-20 py-4"
        } ${dragging ? "border-primary bg-primary-soft" : "border-border-2 hover:border-primary"} ${
          busy ? "cursor-progress opacity-60" : "cursor-pointer"
        }`}
      >
        <NavIcon name="upload" className="size-5 shrink-0 text-muted" />
        <span className="text-sm font-bold">
          {files.length ? "ファイルを追加" : "契約書をドロップ、または選ぶ"}
        </span>
        <input
          id={id}
          type="file"
          multiple
          accept={ACCEPT}
          disabled={busy}
          className="sr-only"
          onChange={(event) => {
            const chosen = [...(event.currentTarget.files ?? [])];
            // Choosing the same file again must fire `change` again.
            event.currentTarget.value = "";
            void add(chosen);
          }}
        />
      </label>
      {files.length || sending.length ? (
        <ul className="divide-y divide-border text-sm" aria-live="polite">
          {files.map(({ id: documentId, name }) => (
            <li key={documentId} className="flex items-center justify-between gap-3 py-1">
              <span className="min-w-0 break-all">{name}</span>
              <input type="hidden" name="documentId" value={documentId} />
              <Button
                size="sm"
                variant="ghost"
                className="max-md:min-h-11"
                aria-label={`${name}を外す`}
                onClick={() => onRemove(documentId)}
              >
                外す
              </Button>
            </li>
          ))}
          {sending.map(({ key, name, state, error }) => (
            <li key={key} className="flex flex-wrap justify-between gap-x-3 py-2">
              <span className="min-w-0 break-all">{name}</span>
              <span className={error ? "font-bold text-danger" : "text-muted"}>
                {error ?? STATES[state]}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
