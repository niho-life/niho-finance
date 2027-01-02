"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { PageHeader } from "@/components/ui/page-header";
import { useToast } from "@/components/ui/toast";
import { uploadLibraryFile } from "@/lib/library/upload-client";
import { copyAction, restoreVersionAction } from "../actions";
import { LibrarySheets, type LibrarySheet, type SheetTarget } from "../sheets";
import { hostOf, kindLabel, libraryUrl, LibraryIcon, Restricted } from "../view";

interface VersionView {
  id: string;
  no: number;
  current: boolean;
  mime: string;
  /** How the browser shows it here; `null` when it has to be downloaded. */
  view: "image" | "pdf" | "text" | null;
}

export function LibraryItem({
  item,
  folderId,
  version,
  versions,
}: {
  item: SheetTarget & {
    canEdit: boolean;
    canCopy: boolean;
    canSetAccess: boolean;
    restricted: string | null;
  };
  folderId: string | null;
  version: VersionView | null;
  versions: readonly {
    id: string;
    no: number;
    current: boolean;
    size: string;
    saved: string;
    restoredFrom: number | null;
  }[];
}) {
  const router = useRouter();
  const toast = useToast();
  const replace = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState<LibrarySheet>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const file = version
    ? `/library/${item.id}/file${version.current ? "" : `?version=${version.id}`}`
    : null;
  const download = file ? `${file}${file.includes("?") ? "&" : "?"}download=1` : null;

  function upload(chosen: File | undefined) {
    if (!chosen) return;
    setError(null);
    startTransition(async () => {
      const result = await uploadLibraryFile(chosen, {
        itemId: item.id,
        revision: item.revision,
      });
      if (result.outcome === "error") return setError(result.message);
      toast("新しい版にしました");
      router.replace(libraryUrl(item.id));
      router.refresh();
    });
  }

  function copy() {
    startTransition(async () => {
      const result = await copyAction({ id: item.id });
      if (!result.ok) return setError(result.error);
      toast("複製しました");
      router.push(libraryUrl(result.data.id));
    });
  }

  function restore() {
    if (!version) return;
    setError(null);
    startTransition(async () => {
      const result = await restoreVersionAction({
        id: item.id,
        versionId: version.id,
        revision: item.revision,
      });
      if (!result.ok) return setError(result.error);
      toast(`${version.no} 版に戻しました`);
      router.replace(libraryUrl(item.id));
      router.refresh();
    });
  }

  return (
    <>
      <PageHeader
        title={item.name}
        meta={item.restricted ? <Restricted label={item.restricted} /> : null}
        actions={
          <>
            {download ? (
              <a
                href={download}
                className={buttonClass({ variant: "primary", className: "max-md:min-h-11" })}
              >
                ダウンロード
              </a>
            ) : null}
            {item.url ? (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className={buttonClass({ variant: "primary", className: "max-md:min-h-11" })}
              >
                リンクを開く
              </a>
            ) : null}
            {item.canEdit || item.canCopy ? (
              <MoreMenu>
                {item.canEdit && item.kind === "file" ? (
                  <Button onClick={() => replace.current?.click()}>ファイルを差し替える</Button>
                ) : null}
                {item.canEdit ? (
                  <Button onClick={() => setSheet({ type: "edit", item })}>名前と説明</Button>
                ) : null}
                {item.canSetAccess ? (
                  <Button onClick={() => setSheet({ type: "access", items: [item] })}>
                    閲覧権限
                  </Button>
                ) : null}
                {item.canEdit ? (
                  <Button onClick={() => setSheet({ type: "move", items: [item] })}>移動</Button>
                ) : null}
                {item.canCopy ? <Button onClick={copy}>複製</Button> : null}
                {item.canEdit ? (
                  <Button onClick={() => setSheet({ type: "trash", items: [item] })}>
                    ゴミ箱に入れる
                  </Button>
                ) : null}
              </MoreMenu>
            ) : null}
          </>
        }
      />
      <input
        ref={replace}
        type="file"
        hidden
        aria-label="差し替えるファイル"
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          upload(chosen);
        }}
      />
      {error ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {error}
        </p>
      ) : null}
      {pending ? (
        <p role="status" className="mb-3 text-sm text-muted">
          処理中…
        </p>
      ) : null}
      {version && !version.current ? (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-border bg-surface-2 px-4 py-2 text-sm"
        >
          <span className="num font-bold">{version.no} 版を表示しています</span>
          {item.canEdit ? (
            <Button size="sm" className="max-md:min-h-11" disabled={pending} onClick={restore}>
              この版に戻す
            </Button>
          ) : null}
          <Link href={libraryUrl(item.id)} className="text-[13px] font-bold underline">
            最新の版へ
          </Link>
        </div>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">
          {file && version ? (
            <Preview file={file} name={item.name} version={version} />
          ) : (
            <p className="flex items-center gap-3 rounded-card border border-border px-5 py-6 text-sm">
              <LibraryIcon kind="link" />
              <span className="min-w-0 break-all">{item.url ? hostOf(item.url) : ""}</span>
            </p>
          )}
        </div>
        <div className="flex flex-col gap-6 text-sm">
          {item.note ? <p className="whitespace-pre-wrap break-words">{item.note}</p> : null}
          {versions.length ? (
            <section aria-labelledby="library-versions">
              <h2 id="library-versions" className="mb-1 text-[15px] font-bold">
                版
              </h2>
              <ol className="divide-y divide-border border-y border-border">
                {versions.map((row) => {
                  const shown = row.id === version?.id;
                  return (
                    <li key={row.id}>
                      <Link
                        href={libraryUrl(item.id, row.current ? {} : { version: row.id })}
                        aria-current={shown ? "true" : undefined}
                        className={`block px-2 py-2 hover:bg-surface-2 max-md:min-h-11 ${shown ? "bg-surface-2" : ""}`}
                      >
                        <span className="num font-bold">{row.no} 版</span>
                        {row.restoredFrom ? (
                          <span className="num ml-2 text-[12px] text-muted">
                            {row.restoredFrom} 版から
                          </span>
                        ) : null}
                        <span className="num block text-[12px] text-muted">
                          {row.saved} · {row.size}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : null}
        </div>
      </div>
      <LibrarySheets
        sheet={sheet}
        folderId={folderId}
        onClose={() => setSheet(null)}
        onDone={(type) => {
          if (type === "trash") router.push(libraryUrl(folderId));
        }}
      />
    </>
  );
}

function Preview({ file, name, version }: { file: string; name: string; version: VersionView }) {
  if (version.view === "image")
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a private file behind a signed URL
      <img
        src={file}
        alt={name}
        className="mx-auto max-h-[80dvh] max-w-full rounded-card border border-border"
      />
    );
  if (version.view)
    return (
      <iframe
        src={file}
        title={name}
        sandbox={version.view === "text" ? "" : undefined}
        className="h-[80dvh] w-full rounded-card border border-border bg-white max-md:h-[60dvh]"
      />
    );
  return (
    <div className="flex items-center gap-4 rounded-card border border-border px-5 py-8">
      <LibraryIcon kind="file" mime={version.mime} className="size-10" />
      <div className="min-w-0 text-sm">
        <p className="break-words font-bold">{kindLabel("file", version.mime)}</p>
        <p className="text-muted">ダウンロードして開いてください</p>
      </div>
    </div>
  );
}
