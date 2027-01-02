"use client";

import { buttonClass } from "@/components/ui/button";
import { hostOf, LibraryIcon } from "../view";
import { ItemFrame, type FrameItem, type FrameVersion } from "./frame";
import { fileUrl, Preview, type VersionView } from "./preview";
import { useReplace } from "./replace";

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
  const replace = useReplace(item);
  const primary = buttonClass({ variant: "primary", className: "max-md:min-h-11" });

  return (
    <ItemFrame
      item={item}
      folderId={folderId}
      shown={version}
      versions={versions}
      busy={replace.pending}
      error={replace.error}
      actions={
        <>
          {version ? (
            <a href={fileUrl(item.id, version, true)} className={primary}>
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
      menu={item.kind === "file" ? replace.menu : null}
    >
      {replace.input}
      {version ? (
        <Preview itemId={item.id} name={item.name} version={version} />
      ) : (
        <p className="flex items-center gap-3 rounded-card border border-border px-5 py-6 text-sm">
          <LibraryIcon kind="link" />
          <span className="min-w-0 break-all">{item.url ? hostOf(item.url) : ""}</span>
        </p>
      )}
    </ItemFrame>
  );
}
