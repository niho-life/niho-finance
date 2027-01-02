"use client";

import { LIBRARY_ZIP_MAX_BYTES, LIBRARY_ZIP_MAX_ITEMS } from "@niho-finance/db/library-rules";
import { useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { loadDownloadAction } from "./actions";
import { fileSize, type LibraryRowView } from "./view";

type Target = Pick<LibraryRowView, "id" | "kind" | "name">;
type Bundle = Extract<Awaited<ReturnType<typeof loadDownloadAction>>, { ok: true }>["data"];

const FORMATS = {
  doc: [
    ["docx", "Word"],
    ["pdf", "PDF"],
    ["md", "Markdown"],
  ],
  sheet: [
    ["xlsx", "Excel"],
    ["csv", "CSV"],
    ["pdf", "PDF"],
  ],
} as const;

const zipUrl = (ids: readonly string[]) =>
  `/library/download?${new URLSearchParams(ids.map((id) => ["id", id]))}`;

/** Fetched rather than linked, so that the reason is shown when it cannot be made. */
async function save(url: string) {
  const failed = "ダウンロードできませんでした";
  try {
    const response = await fetch(url);
    if (!response.ok) {
      const { error } = (await response.json().catch(() => ({}))) as { error?: unknown };
      return typeof error === "string" ? error : failed;
    }
    const name = /filename\*=UTF-8''([^;]+)/.exec(
      response.headers.get("content-disposition") ?? "",
    );
    const href = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = href;
    link.download = decodeURIComponent(name?.[1] ?? "");
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
    return null;
  } catch {
    return failed;
  }
}

const amount = ({ count, bytes }: { count: number; bytes: number }) =>
  `${count.toLocaleString("ja-JP")} 件 · ${fileSize(bytes)}`;

/** One document or sheet in the chosen format; folders, and two or more at once, in one ZIP. */
export function DownloadSheet({
  items,
  versionId,
  onClose,
}: {
  items: readonly Target[] | null;
  /** An earlier version of the one document or sheet. */
  versionId?: string | undefined;
  onClose: () => void;
}) {
  const one = items?.length === 1 ? items[0]! : null;
  const formats = one && (one.kind === "doc" || one.kind === "sheet") ? FORMATS[one.kind] : null;
  const ids = items && !formats ? items.map((item) => item.id).join(" ") : "";
  const [loaded, setLoaded] = useState<{ ids: string; bundle?: Bundle; error?: string }>();

  useEffect(() => {
    if (!ids) return;
    let current = true;
    void loadDownloadAction({ ids: ids.split(" ") }).then((result) => {
      if (current)
        setLoaded({ ids, ...(result.ok ? { bundle: result.data } : { error: result.error }) });
    });
    return () => {
      current = false;
      setLoaded(undefined);
    };
  }, [ids]);

  const { bundle, error } = loaded?.ids === ids ? loaded : {};

  const [making, setMaking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  function close() {
    setProblem(null);
    onClose();
  }
  async function make(format: string) {
    setMaking(format);
    setProblem(null);
    const query = new URLSearchParams({ format, ...(versionId ? { version: versionId } : {}) });
    const reason = await save(`/library/${one!.id}/download?${query}`);
    setMaking(null);
    if (reason) setProblem(reason);
    else close();
  }

  return (
    <Sheet
      open={items !== null}
      onClose={close}
      title="ダウンロード"
      description={one?.name}
      footer={
        bundle && !bundle.tooLarge ? (
          <a
            href={zipUrl(ids.split(" "))}
            download
            onClick={close}
            className={buttonClass({ variant: "primary", className: "w-full" })}
          >
            ダウンロードする
          </a>
        ) : null
      }
    >
      {formats ? (
        <>
          <ul className="divide-y divide-border border-y border-border">
            {formats.map(([format, label]) => (
              <li key={format}>
                <button
                  type="button"
                  disabled={making !== null}
                  onClick={() => void make(format)}
                  className={`${ROW} w-full text-left enabled:hover:bg-surface-2 disabled:text-muted`}
                >
                  <span className="flex-1 font-bold">{label}</span>
                  {making === format ? (
                    <span role="status" className="text-[12px]">
                      作成中…
                    </span>
                  ) : (
                    <DownIcon />
                  )}
                </button>
              </li>
            ))}
          </ul>
          {problem ? (
            <p role="alert" className="mt-3 text-sm text-danger">
              {problem}
            </p>
          ) : null}
        </>
      ) : error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : !bundle ? (
        <p role="status" className="text-sm text-muted">
          読み込み中…
        </p>
      ) : (
        <>
          <p className="num text-[15px] font-bold">資料 {amount(bundle)}</p>
          {bundle.tooLarge ? (
            <>
              <p role="alert" className="mt-1 text-sm">
                一度にダウンロードできるのは {LIBRARY_ZIP_MAX_ITEMS.toLocaleString("ja-JP")} 件・
                {fileSize(LIBRARY_ZIP_MAX_BYTES)} までです。分けてダウンロードしてください。
              </p>
              <ul className="mt-4 divide-y divide-border border-y border-border">
                {bundle.folders.map((folder) => (
                  <FolderRow key={folder.id} {...folder} />
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

const ROW = "flex min-h-12 items-center gap-3 px-2 text-[14px]";

function DownIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-4 shrink-0 text-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 4v11M7.5 11 12 15.5 16.5 11M5 20h14" />
    </svg>
  );
}

function FolderRow({ id, name, count, bytes }: Bundle["folders"][number]) {
  const body = (
    <>
      <span className="min-w-0 flex-1 break-words font-bold">{name}</span>
      <span className="num text-[12px] text-muted">{amount({ count, bytes })}</span>
    </>
  );
  return (
    <li>
      {count > LIBRARY_ZIP_MAX_ITEMS || bytes > LIBRARY_ZIP_MAX_BYTES ? (
        <div className={`${ROW} text-muted`}>{body}</div>
      ) : (
        <a href={zipUrl([id])} download className={`${ROW} hover:bg-surface-2`}>
          {body}
          <DownIcon />
        </a>
      )}
    </li>
  );
}
