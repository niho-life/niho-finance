"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { useToast } from "@/components/ui/toast";
import type { UploadState } from "@/lib/documents/upload-transport";
import { uploadLibraryFile } from "@/lib/library/upload-client";
import type { LibraryResult } from "./types";

const STATES: Record<UploadState | "waiting", string> = {
  waiting: "待機中",
  hashing: "計算中",
  uploading: "送信中",
  registering: "登録中",
};

interface Sending {
  key: number;
  name: string;
  state: UploadState | "waiting";
  error?: string;
}

/** Where a new file goes; asked for only when there is a file to put. */
export type Place = () => Promise<LibraryResult<{ id: string | null }>>;

/** Files chosen, photographed or dropped, sent one by one into `place`. */
export function useUploads(place: Place, canAdd: boolean) {
  const router = useRouter();
  const toast = useToast();
  const files = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<readonly Sending[]>([]);
  const [dragging, setDragging] = useState(false);
  const busy = sending.some((item) => !item.error);

  async function add(list: readonly File[]) {
    if (!list.length || busy) return;
    const items = list.map((file, index) => ({ file, key: Date.now() + index }));
    setSending(items.map(({ file, key }) => ({ key, name: file.name, state: "waiting" })));
    const fail = (key: number, error: string) =>
      setSending((rest) => rest.map((item) => (item.key === key ? { ...item, error } : item)));
    const folder = await place();
    if (!folder.ok) return items.forEach(({ key }) => fail(key, folder.error));
    let saved = 0;
    for (const { file, key } of items) {
      const result = await uploadLibraryFile(file, { parentId: folder.data.id }, (state) =>
        setSending((rest) => rest.map((item) => (item.key === key ? { ...item, state } : item))),
      );
      if (result.outcome === "error") {
        fail(key, result.message);
        continue;
      }
      saved += 1;
      setSending((rest) => rest.filter((item) => item.key !== key));
    }
    if (saved) {
      toast(`${saved} 件を置きました`);
      router.refresh();
    }
  }

  function change(event: ChangeEvent<HTMLInputElement>) {
    const list = [...(event.currentTarget.files ?? [])];
    // Choosing the same file again must fire `change` again.
    event.currentTarget.value = "";
    void add(list);
  }

  return {
    choose: () => files.current?.click(),
    shoot: () => camera.current?.click(),
    drop: {
      onDragOver: (event: DragEvent) => {
        if (!canAdd || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop: (event: DragEvent) => {
        if (!canAdd) return;
        event.preventDefault();
        setDragging(false);
        void add([...event.dataTransfer.files]);
      },
    },
    dropClass: `rounded-card ${dragging ? "outline-2 outline-offset-4 outline-dashed outline-primary" : ""}`,
    /** The hidden inputs, and the files on their way. */
    list: (
      <>
        <input
          ref={files}
          type="file"
          multiple
          hidden
          aria-label="置くファイル"
          onChange={change}
        />
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-label="撮影"
          onChange={change}
        />
        {sending.length ? (
          <ul
            aria-live="polite"
            aria-label="置いているファイル"
            className="mb-3 divide-y divide-border rounded-card border border-border px-4 text-sm"
          >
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
      </>
    ),
  };
}
