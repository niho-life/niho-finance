"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function ArchiveSelection({ children }: { children: ReactNode }) {
  const [count, setCount] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const body = new URLSearchParams(
        new FormData(event.currentTarget)
          .getAll("documentId")
          .filter((id) => typeof id === "string")
          .map((id) => ["documentId", id]),
      );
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
      method="post"
      action="/api/documents/archive"
      onSubmit={(event) => void download(event)}
      onChange={(event) => setCount(new FormData(event.currentTarget).getAll("documentId").length)}
    >
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant="secondary" disabled={count === 0 || pending}>
          {pending ? "ZIP を作成中" : "選んだ証憑をダウンロード"}
        </Button>
        <span className="num text-[13px] text-muted" aria-live="polite">
          {count} 件を選択
        </span>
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
