"use client";

import type { LibraryDoc, LibrarySheet } from "@niho-finance/db/library-body";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { DocView, docHeadings, type DocHeading } from "../editor/doc-view";
import { DocOutline } from "../editor/outline";
import { SheetGrid } from "../editor/sheet-grid";
import { useLibraryEdit } from "../editor/use-edit";
import { libraryUrl } from "../view";
import { ItemFrame, type FrameItem, type FrameVersion } from "./frame";

// The editor is large: reading never loads it.
const DocEditor = lazy(() =>
  import("../editor/doc-editor").then((module) => ({ default: module.DocEditor })),
);

const STATES = {
  saved: "保存済み",
  saving: "保存中",
  failed: "保存できていません",
  lost: "保存できていません",
} as const;

/** A document or a sheet: read, and written in the same place (40-library §9). */
export function LibraryBody({
  item,
  folderId,
  shown,
  versions,
  content,
  seq,
  unsaved,
  editing,
  autoStart,
}: {
  item: FrameItem;
  folderId: string | null;
  shown: { id: string; no: number; current: boolean } | null;
  versions: readonly FrameVersion[];
  content: { kind: "doc"; body: LibraryDoc } | { kind: "sheet"; body: LibrarySheet };
  seq: number;
  unsaved: boolean;
  /** Who else is writing now. */
  editing: string | null;
  /** Just made: writing starts at once. */
  autoStart: boolean;
}) {
  const toast = useToast();
  const edit = useLibraryEdit(item.id);
  const { session, save, holder } = edit;
  const page = useRef<HTMLDivElement>(null);
  /** null until the first change: the headings are those of the saved text. */
  const [written, setWritten] = useState<DocHeading[] | null>(null);
  const onHeadings = useCallback((next: DocHeading[]) => setWritten(next), []);

  const started = useRef(false);
  const { start } = edit;
  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    window.history.replaceState(null, "", libraryUrl(item.id));
    start();
  });

  const saved = content.kind === "doc" ? docHeadings(content.body) : [];
  const headings = session ? (written ?? saved) : saved;
  const outline =
    headings.length >= 3 ? (
      <DocOutline
        headings={headings}
        onSelect={(index) => {
          const places = page.current?.querySelectorAll(".library-doc :is(h1, h2, h3)");
          places?.[index]?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />
    ) : null;

  return (
    <ItemFrame
      item={session ? { ...item, confirm: null } : item}
      folderId={folderId}
      shown={shown}
      versions={session ? [] : versions}
      unsaved={unsaved}
      wide={content.kind === "sheet"}
      error={edit.error}
      status={
        session ? (
          <span role="status" className={save.state === "failed" ? "font-bold text-danger" : ""}>
            {STATES[save.state]}
          </span>
        ) : editing ? (
          <span>{editing}が編集中</span>
        ) : null
      }
      actions={
        session ? (
          save.state === "lost" ? null : (
            <Button
              variant="primary"
              className="max-md:min-h-11"
              disabled={edit.pending}
              onClick={edit.finish}
            >
              編集を終える
            </Button>
          )
        ) : item.canEdit && (!shown || shown.current) ? (
          <Button
            variant="primary"
            className="max-md:min-h-11"
            disabled={edit.pending}
            onClick={() => edit.start()}
          >
            編集
          </Button>
        ) : null
      }
      aside={
        outline ? (
          // The lists under it pass behind it.
          <nav
            aria-label="目次"
            className="bg-surface pb-2 max-lg:hidden lg:sticky lg:top-0 lg:z-10 lg:-mt-4 lg:pt-4"
          >
            <h2 className="mb-1 text-[15px] font-bold">目次</h2>
            {outline}
          </nav>
        ) : null
      }
    >
      {session && save.state === "lost" ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-danger px-4 py-3 text-sm"
        >
          <span className="min-w-0 flex-1 basis-80 font-bold">
            ほかの画面で編集が始まったため、このあとの変更は保存されていません
          </span>
          <Button
            size="sm"
            className="max-md:min-h-11"
            onClick={() =>
              void edit.handle.current?.copy().then(
                () => toast("コピーしました"),
                () => toast("コピーできませんでした。文字を選んでコピーしてください"),
              )
            }
          >
            書いた内容をコピー
          </Button>
          <Button
            size="sm"
            className="max-md:min-h-11"
            onClick={() => {
              edit.leave();
              window.location.reload();
            }}
          >
            最新の内容を開く
          </Button>
        </div>
      ) : null}
      {session && save.state === "failed" && save.message ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {save.message}
        </p>
      ) : null}
      {outline ? (
        <details className="mb-4 rounded-card border border-border px-3 py-2 lg:hidden">
          <summary className="text-sm font-bold max-md:min-h-11 max-md:content-center">
            目次
          </summary>
          {outline}
        </details>
      ) : null}
      <div ref={page} className={content.kind === "doc" ? "max-w-[46rem]" : ""}>
        {content.kind === "doc" ? (
          session ? (
            <Suspense fallback={<DocView doc={session.body as LibraryDoc} itemId={item.id} />}>
              <DocEditor
                key={session.key}
                itemId={item.id}
                name={item.name}
                initial={session.body as LibraryDoc}
                fresh={autoStart}
                locked={save.state === "lost"}
                handle={edit.handle}
                onChange={edit.change}
                onHeadings={onHeadings}
              />
            </Suspense>
          ) : (
            <DocView doc={content.body} itemId={item.id} />
          )
        ) : (
          <SheetGrid
            key={session?.key ?? `${seq}:${shown?.id ?? ""}`}
            name={item.name}
            initial={session ? (session.body as LibrarySheet) : content.body}
            editable={session !== null && save.state !== "lost"}
            handle={edit.handle}
            onChange={edit.change}
          />
        )}
      </div>
      <ConfirmDialog
        open={holder !== null}
        title={holder?.mine ? "別の画面で編集中です" : `${holder?.name ?? ""}が編集中です`}
        confirmLabel="引き継ぐ"
        pending={edit.pending}
        onCancel={edit.cancelTakeOver}
        onConfirm={() => edit.start(true)}
      >
        <p className="text-sm">
          引き継ぐと、{holder?.mine ? "その画面" : `${holder?.name ?? ""}の画面`}
          では保存が止まります。ここまでの内容は版に残ります。
        </p>
      </ConfirmDialog>
    </ItemFrame>
  );
}
