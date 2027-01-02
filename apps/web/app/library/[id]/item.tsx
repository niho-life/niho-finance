"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { uploadLibraryFile } from "@/lib/library/upload-client";
import { hostOf, kindLabel, libraryUrl, LibraryIcon } from "../view";
import { ItemFrame, type FrameItem, type FrameVersion } from "./frame";

interface VersionView {
  id: string;
  no: number;
  current: boolean;
  mime: string | null;
  /** How the browser shows it here; `null` when it has to be downloaded. */
  view: "image" | "pdf" | "text" | null;
}

/** A file or a link. */
export function LibraryItem({
  item,
  folderId,
  version,
  versions,
}: {
  item: FrameItem;
  folderId: string | null;
  version: VersionView | null;
  versions: readonly FrameVersion[];
}) {
  const router = useRouter();
  const toast = useToast();
  const replace = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const file = version
    ? `/library/${item.id}/file${version.current ? "" : `?version=${version.id}`}`
    : null;
  const download = file ? `${file}${file.includes("?") ? "&" : "?"}download=1` : null;
  const primary = buttonClass({ variant: "primary", className: "max-md:min-h-11" });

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

  return (
    <ItemFrame
      item={item}
      folderId={folderId}
      shown={version}
      versions={versions}
      busy={pending}
      error={error}
      actions={
        <>
          {download ? (
            <a href={download} className={primary}>
              ダウンロード
            </a>
          ) : null}
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer" className={primary}>
              リンクを開く
            </a>
          ) : null}
        </>
      }
      menu={
        item.kind === "file" ? (
          <Button onClick={() => replace.current?.click()}>ファイルを差し替える</Button>
        ) : null
      }
    >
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
      {file && version ? (
        <Preview file={file} name={item.name} version={version} />
      ) : (
        <p className="flex items-center gap-3 rounded-card border border-border px-5 py-6 text-sm">
          <LibraryIcon kind="link" />
          <span className="min-w-0 break-all">{item.url ? hostOf(item.url) : ""}</span>
        </p>
      )}
    </ItemFrame>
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
