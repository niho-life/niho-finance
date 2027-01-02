"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { PageHeader } from "@/components/ui/page-header";
import { useToast } from "@/components/ui/toast";
import { copyAction, restoreVersionAction } from "../actions";
import { DownloadSheet } from "../download-sheet";
import { LibrarySheets, type LibraryPanel, type SheetTarget } from "../sheets";
import { libraryUrl, Restricted } from "../view";
import { useComments, type CommentsView } from "./comments";
import {
  ConfirmBar,
  ConfirmHistory,
  ConfirmSheet,
  openRequest,
  type ConfirmPanel,
  type ConfirmView,
} from "./confirm";

export type FrameItem = SheetTarget & {
  canEdit: boolean;
  canCopy: boolean;
  canSetAccess: boolean;
  restricted: string | null;
  /** null for a link, and while it is written. */
  confirm: ConfirmView | null;
  comments: CommentsView | null;
};

export interface FrameVersion {
  id: string;
  no: number;
  /** Its content is what the resource holds now. */
  current: boolean;
  size: string;
  saved: string;
  restoredFrom: number | null;
}

/** The head, the menu, and the versions: the same for a file, a document and a sheet. */
export function ItemFrame({
  item,
  folderId,
  shown,
  versions,
  unsaved = false,
  status,
  actions,
  menu,
  aside,
  wide = false,
  busy = false,
  error: problem = null,
  children,
}: {
  item: FrameItem;
  folderId: string | null;
  /** The version on the screen; null for what the resource holds now. */
  shown: { id: string; no: number; current: boolean } | null;
  versions: readonly FrameVersion[];
  /** What it holds now is not in any version yet. */
  unsaved?: boolean;
  status?: ReactNode;
  actions?: ReactNode;
  /** More choices above the common ones. */
  menu?: ReactNode;
  aside?: ReactNode;
  /** The content takes the whole width, and the versions go under it. */
  wide?: boolean;
  busy?: boolean;
  error?: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const [sheet, setSheet] = useState<LibraryPanel>(null);
  const [downloading, setDownloading] = useState(false);
  const [confirming, setConfirming] = useState<ConfirmPanel>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const error = problem ?? failed;
  const { confirm } = item;
  const latest = !shown || shown.current;
  const done = latest ? confirm?.mine?.done : null;
  const page = useRef<HTMLDivElement>(null);
  // A file has the button beside its name.
  const written = item.kind === "doc" || item.kind === "sheet";
  const comments = useComments({
    itemId: item.id,
    view: item.comments,
    page,
    marked: item.kind === "doc" && latest,
  });

  function copy() {
    startTransition(async () => {
      const result = await copyAction({ id: item.id });
      if (!result.ok) return setFailed(result.error);
      toast("複製しました");
      router.push(libraryUrl(result.data.id));
    });
  }

  function restore() {
    if (!shown) return;
    setFailed(null);
    startTransition(async () => {
      const result = await restoreVersionAction({
        id: item.id,
        versionId: shown.id,
        revision: item.revision,
      });
      if (!result.ok) return setFailed(result.error);
      toast(`${shown.no} 版に戻しました`);
      router.replace(libraryUrl(item.id));
      router.refresh();
    });
  }

  return (
    <>
      <PageHeader
        title={item.name}
        meta={
          item.restricted || status || done ? (
            <span className="inline-flex flex-wrap items-center gap-x-3">
              {item.restricted ? <Restricted label={item.restricted} /> : null}
              {done ? <span className="num">確認済み · {done}</span> : null}
              {status}
            </span>
          ) : null
        }
        actions={
          <>
            {comments.button}
            {actions}
            {written || item.canEdit || item.canCopy ? (
              <MoreMenu closeOnSelect>
                {menu}
                {confirm?.requests && !openRequest(confirm) ? (
                  <Button onClick={() => setConfirming("ask")}>確認を求める</Button>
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
                {written ? (
                  <Button onClick={() => setDownloading(true)}>ダウンロード</Button>
                ) : null}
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
      {error ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {error}
        </p>
      ) : null}
      {pending || busy ? (
        <p role="status" className="mb-3 text-sm text-muted">
          処理中…
        </p>
      ) : null}
      {shown && !shown.current ? (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-border bg-surface-2 px-4 py-2 text-sm"
        >
          <span className="num font-bold">{shown.no} 版を表示しています</span>
          {item.canEdit ? (
            <Button size="sm" className="max-md:min-h-11" disabled={pending} onClick={restore}>
              この版に戻す
            </Button>
          ) : null}
          <Link href={libraryUrl(item.id)} className="text-[13px] font-bold underline">
            最新の内容へ
          </Link>
        </div>
      ) : null}
      <div
        className={`grid gap-6 ${
          comments.open
            ? "lg:grid-cols-[minmax(0,1fr)_20rem]"
            : wide
              ? ""
              : "lg:grid-cols-[minmax(0,1fr)_17rem]"
        }`}
      >
        <div ref={page} className="relative min-w-0">
          {children}
          {comments.picker}
        </div>
        {comments.panel}
        {/* The comments take its place at the side. */}
        <div
          className={`flex flex-col gap-6 text-sm ${wide ? "max-w-md" : comments.open ? "lg:hidden" : ""}`}
        >
          {item.note ? <p className="whitespace-pre-wrap break-words">{item.note}</p> : null}
          {aside}
          {confirm?.requests?.length ? (
            <ConfirmHistory requests={confirm.requests} onOpen={setConfirming} />
          ) : null}
          {versions.length ? (
            <Versions id={item.id} shown={shown} versions={versions} unsaved={unsaved} />
          ) : null}
        </div>
      </div>
      {confirm && latest ? <ConfirmBar itemId={item.id} confirm={confirm} /> : null}
      {confirm ? (
        <ConfirmSheet item={item} confirm={confirm} panel={confirming} onPanel={setConfirming} />
      ) : null}
      <DownloadSheet
        items={downloading ? [item] : null}
        versionId={latest ? undefined : shown.id}
        onClose={() => setDownloading(false)}
      />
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

function Versions({
  id,
  shown,
  versions,
  unsaved,
}: {
  id: string;
  shown: { id: string } | null;
  versions: readonly FrameVersion[];
  unsaved: boolean;
}) {
  const row = (active: boolean) =>
    `block px-2 py-2 hover:bg-surface-2 max-md:min-h-11 ${active ? "bg-surface-2" : ""}`;
  return (
    <section aria-labelledby="library-versions">
      <h2 id="library-versions" className="mb-1 text-[15px] font-bold">
        版
      </h2>
      <ol className="divide-y divide-border border-y border-border">
        {unsaved ? (
          <li>
            <Link
              href={libraryUrl(id)}
              aria-current={shown ? undefined : "true"}
              className={row(!shown)}
            >
              <span className="font-bold">最新の内容</span>
              <span className="block text-[12px] text-muted">編集を終えると版になります</span>
            </Link>
          </li>
        ) : null}
        {versions.map((version) => {
          const active = shown ? shown.id === version.id : version.current;
          return (
            <li key={version.id}>
              <Link
                href={libraryUrl(id, version.current ? {} : { version: version.id })}
                aria-current={active ? "true" : undefined}
                className={row(active)}
              >
                <span className="num font-bold">{version.no} 版</span>
                {version.restoredFrom ? (
                  <span className="num ml-2 text-[12px] text-muted">
                    {version.restoredFrom} 版から
                  </span>
                ) : null}
                <span className="num block text-[12px] text-muted">
                  {[version.saved, version.size].filter(Boolean).join(" · ")}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
