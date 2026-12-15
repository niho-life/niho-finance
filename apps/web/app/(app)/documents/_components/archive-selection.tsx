"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function ArchiveSelection({
  children,
  filters,
  total,
  pageCount,
}: {
  children: ReactNode;
  filters: string;
  total: number;
  pageCount: number;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [count, setCount] = useState(0);
  const [all, setAll] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  function clear() {
    form.current?.reset();
    setCount(0);
    setAll(false);
    setError("");
  }

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const body = new URLSearchParams();
      if (all) {
        body.set("all", "1");
        body.set("filters", filters);
      } else {
        for (const id of new FormData(event.currentTarget).getAll("documentId")) {
          if (typeof id === "string") body.append("documentId", id);
        }
      }
      const response = await fetch("/api/documents/archive", { method: "POST", body });
      if (!response.ok) {
        const result: unknown = await response.json().catch(() => null);
        setError(
          result &&
            typeof result === "object" &&
            "error" in result &&
            typeof result.error === "string"
            ? result.error
            : "証憑をダウンロードできませんでした",
        );
        return;
      }
      const href = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = href;
      link.download = "documents.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
    } catch {
      setError("証憑をダウンロードできませんでした");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      ref={form}
      method="post"
      action="/api/documents/archive"
      onSubmit={(event) => void download(event)}
      onChange={(event) => {
        setCount(new FormData(event.currentTarget).getAll("documentId").length);
        setAll(false);
      }}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-y border-border bg-surface py-2">
        <label className="flex min-h-8 items-center gap-2 text-[13px] font-semibold">
          <input
            type="checkbox"
            className="size-6"
            checked={pageCount > 0 && count === pageCount}
            disabled={pending || pageCount === 0}
            ref={(input) => {
              if (input) input.indeterminate = count > 0 && count < pageCount;
            }}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              form.current
                ?.querySelectorAll<HTMLInputElement>('input[name="documentId"]')
                .forEach((input) => {
                  input.checked = checked;
                });
              setCount(checked ? pageCount : 0);
              setAll(false);
              setError("");
            }}
          />
          {count > 0 ? `${(all ? total : count).toLocaleString("ja-JP")} 件を選択中` : "すべて選ぶ"}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {count > 0 ? (
            <Button size="sm" variant="ghost" onClick={clear} disabled={pending}>
              選択を外す
            </Button>
          ) : null}
          <Button type="submit" size="sm" variant="secondary" disabled={pending || count === 0}>
            {pending ? "ZIP を作成中" : "選んだ証憑を書き出す"}
          </Button>
        </div>
        {!all && count === pageCount && total > pageCount ? (
          <Button size="sm" variant="ghost" onClick={() => setAll(true)} disabled={pending}>
            条件に合う {total.toLocaleString("ja-JP")} 件をすべて選ぶ
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mb-2 text-danger">
          {error}
        </p>
      ) : null}
      {children}
    </form>
  );
}
