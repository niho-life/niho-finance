"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionMenu, MoreMenu } from "@/components/ui/more-menu";
import { PageHeader } from "@/components/ui/page-header";
import { SelectionBar } from "@/components/ui/selection-bar";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import type { UploadState } from "@/lib/documents/upload-transport";
import { uploadLibraryFile } from "@/lib/library/upload-client";
import { copyAction } from "./actions";
import { LibrarySheets, parentUrl, type LibraryPanel, type SheetTarget } from "./sheets";
import { hostOf, libraryUrl, LibraryIcon, Restricted, type LibraryRowView } from "./view";

const COLUMNS = {
  columns: "1.5rem minmax(0,1fr) 8rem 13rem 5rem",
  mobileColumns: "1.5rem minmax(0,1fr)",
};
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

export function LibraryBrowser({
  title,
  restricted,
  folder,
  path,
  rows,
  canAdd,
  found,
  sorts,
  notice,
  children,
  pages,
}: {
  title: string;
  restricted: string | null;
  /** The open folder; `null` at the top. */
  folder: (SheetTarget & { canEdit: boolean }) | null;
  path: readonly { id: string; name: string }[];
  rows: readonly LibraryRowView[];
  canAdd: boolean;
  /** Showing the result of a search. */
  found: boolean;
  sorts: { name: string; updated: string; current: "name" | "updated" };
  /** Above everything: what waits for the one on the screen. */
  notice: ReactNode;
  /** The search form. */
  children: ReactNode;
  pages: ReactNode;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const files = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [sheet, setSheet] = useState<LibraryPanel>(null);
  const [sending, setSending] = useState<readonly Sending[]>([]);
  const [dragging, setDragging] = useState(false);
  const folderId = folder?.id ?? null;
  const chosen = rows.filter((row) => (row.canEdit || row.canCopy) && selected.includes(row.id));
  const one = chosen.length === 1 ? chosen[0]! : null;
  const canChange = chosen.every((row) => row.canEdit);
  const busy = sending.some((item) => !item.error);

  async function add(list: readonly File[]) {
    if (!list.length || busy) return;
    const items = list.map((file, index) => ({ file, key: Date.now() + index }));
    setSending(items.map(({ file, key }) => ({ key, name: file.name, state: "waiting" })));
    let saved = 0;
    for (const { file, key } of items) {
      const result = await uploadLibraryFile(file, { parentId: folderId }, (state) =>
        setSending((rest) => rest.map((item) => (item.key === key ? { ...item, state } : item))),
      );
      if (result.outcome === "error") {
        setSending((rest) =>
          rest.map((item) => (item.key === key ? { ...item, error: result.message } : item)),
        );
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

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void add([...event.dataTransfer.files]);
  }

  async function copy() {
    if (!one) return;
    const result = await copyAction({ id: one.id });
    if (!result.ok) return toast(result.error);
    setSelected([]);
    toast("複製しました");
    router.refresh();
  }

  function toggle(rowId: string) {
    setSelected((list) => {
      if (list.includes(rowId)) return list.filter((item) => item !== rowId);
      const row = rows.find((item) => item.id === rowId);
      if (!row?.canEdit || chosen.some((item) => !item.canEdit)) return [rowId];
      return [...list, rowId];
    });
  }

  const choose = (
    <Button variant="primary" className="max-md:min-h-11" onClick={() => files.current?.click()}>
      ファイルを置く
    </Button>
  );
  return (
    <div
      onDragOver={(event) => {
        if (!canAdd || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={canAdd ? drop : undefined}
      className={`min-h-[60dvh] rounded-card ${dragging ? "outline-2 outline-offset-4 outline-dashed outline-primary" : ""}`}
    >
      <PageHeader
        title={title}
        meta={restricted ? <Restricted label={restricted} /> : null}
        actions={
          <>
            {canAdd ? (
              <ActionMenu label="追加" variant="primary" closeOnSelect>
                <Button onClick={() => setSheet({ type: "doc" })}>文書を書く</Button>
                <Button onClick={() => setSheet({ type: "sheet" })}>表を作る</Button>
                <Button onClick={() => files.current?.click()}>ファイルを置く</Button>
                <Button className="md:hidden" onClick={() => camera.current?.click()}>
                  撮影する
                </Button>
                <Button onClick={() => setSheet({ type: "folder" })}>フォルダを作る</Button>
                <Button onClick={() => setSheet({ type: "link" })}>リンクを置く</Button>
              </ActionMenu>
            ) : null}
            <MoreMenu closeOnSelect>
              {folder?.canEdit ? (
                <>
                  <Button onClick={() => setSheet({ type: "edit", item: folder })}>
                    名前と説明
                  </Button>
                  <Button onClick={() => setSheet({ type: "access", items: [folder] })}>
                    閲覧権限
                  </Button>
                  <Button onClick={() => setSheet({ type: "move", items: [folder] })}>移動</Button>
                  <Button onClick={() => setSheet({ type: "trash", items: [folder] })}>
                    ゴミ箱に入れる
                  </Button>
                </>
              ) : null}
              <Link
                href="/library/trash"
                className="flex min-h-11 items-center text-sm font-bold hover:text-primary-ink"
              >
                ゴミ箱を開く
              </Link>
            </MoreMenu>
          </>
        }
      />
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="置くファイル"
        onChange={(event) => {
          const list = [...(event.currentTarget.files ?? [])];
          // Choosing the same file again must fire `change` again.
          event.currentTarget.value = "";
          void add(list);
        }}
      />
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        aria-label="撮影"
        onChange={(event) => {
          const list = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          void add(list);
        }}
      />
      {notice}
      {rows.length || found ? children : null}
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
      {rows.length ? (
        <Table label="資料">
          <TableHead {...COLUMNS}>
            <Th />
            <Th>
              <SortLink href={sorts.name} active={sorts.current === "name"}>
                名前
              </SortLink>
            </Th>
            <Th>閲覧権限</Th>
            <Th>
              <SortLink href={sorts.updated} active={sorts.current === "updated"}>
                更新
              </SortLink>
            </Th>
            <Th align="right">大きさ</Th>
          </TableHead>
          {rows.map((row) => (
            <TableRow key={row.id} {...COLUMNS} aria-selected={selected.includes(row.id)}>
              <Td>
                {row.canEdit || row.canCopy ? (
                  <input
                    type="checkbox"
                    aria-label={`${row.name}を選ぶ`}
                    checked={selected.includes(row.id)}
                    onChange={() => toggle(row.id)}
                    className="size-4 cursor-pointer accent-[var(--primary)]"
                  />
                ) : null}
              </Td>
              <Td>
                <NameLink row={row} />
              </Td>
              <Td sm={row.restricted ? "full" : "hide"}>
                {row.restricted ? <Restricted label={row.restricted} /> : null}
              </Td>
              <Td sm="full" className="num text-[13px] text-muted">
                {row.updated}
              </Td>
              <Td align="right" sm="hide" className="text-[13px] text-muted">
                {row.size}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <EmptyState
          title={found ? "条件に合う資料はありません" : "資料はまだありません"}
          action={canAdd && !found ? choose : null}
        />
      )}
      {pages}
      {chosen.length ? (
        <SelectionBar label="選んだ資料の操作">
          <span className="num mr-2 font-bold" id={`${id}-count`}>
            {chosen.length} 件
          </span>
          {one?.canEdit ? (
            <Button size="sm" onClick={() => setSheet({ type: "edit", item: one })}>
              名前と説明
            </Button>
          ) : null}
          {canChange ? (
            <>
              <Button size="sm" onClick={() => setSheet({ type: "move", items: chosen })}>
                移動
              </Button>
              {chosen.every((row) => row.canSetAccess) ? (
                <Button size="sm" onClick={() => setSheet({ type: "access", items: chosen })}>
                  閲覧権限
                </Button>
              ) : null}
            </>
          ) : null}
          {one?.canCopy ? (
            <Button size="sm" onClick={() => void copy()}>
              複製
            </Button>
          ) : null}
          {canChange ? (
            <Button size="sm" onClick={() => setSheet({ type: "trash", items: chosen })}>
              ゴミ箱に入れる
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected([])}>
            選択を外す
          </Button>
        </SelectionBar>
      ) : null}
      <LibrarySheets
        sheet={sheet}
        folderId={
          sheet && "items" in sheet && sheet.items[0]?.id === folderId
            ? (path.at(-1)?.id ?? null)
            : folderId
        }
        onClose={() => setSheet(null)}
        onDone={(type) => {
          setSelected([]);
          if (type === "trash" && sheet && "items" in sheet && sheet.items[0]?.id === folderId)
            router.push(parentUrl(path));
        }}
      />
    </div>
  );
}

function SortLink({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "true" : undefined}
      className={`hover:text-text ${active ? "font-bold text-text" : ""}`}
    >
      {children}
      {active ? <span aria-hidden="true"> ▾</span> : null}
    </Link>
  );
}

function NameLink({ row }: { row: LibraryRowView }) {
  const body = (
    <>
      <LibraryIcon kind={row.kind} mime={row.mime} />
      <span className="min-w-0">
        <span className="block break-words font-bold">{row.name}</span>
        {row.url || row.place ? (
          <span className="block truncate text-[12px] font-normal text-muted">
            {[row.url ? hostOf(row.url) : "", row.place].filter(Boolean).join(" · ")}
          </span>
        ) : null}
        {row.excerpt ? (
          <span className="line-clamp-2 text-[12px] font-normal text-muted">{row.excerpt}</span>
        ) : null}
      </span>
    </>
  );
  const className = "flex min-h-10 items-center gap-3 hover:text-primary-ink max-md:min-h-11";
  return row.url ? (
    <a href={row.url} target="_blank" rel="noreferrer" className={className}>
      {body}
    </a>
  ) : (
    <Link href={libraryUrl(row.id)} className={className}>
      {body}
    </Link>
  );
}
