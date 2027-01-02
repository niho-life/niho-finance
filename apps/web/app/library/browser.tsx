"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type ReactNode } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ActionMenu, MoreMenu } from "@/components/ui/more-menu";
import { PageHeader } from "@/components/ui/page-header";
import { SelectionBar } from "@/components/ui/selection-bar";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { copyAction } from "./actions";
import { DownloadSheet } from "./download-sheet";
import { LibrarySheets, parentUrl, type LibraryPanel, type SheetTarget } from "./sheets";
import { useUploads } from "./uploads";
import { NameLink, Restricted, type LibraryRowView } from "./view";

const COLUMNS = {
  columns: "1.5rem minmax(0,1fr) 8rem 13rem 5rem",
  mobileColumns: "1.5rem minmax(0,1fr)",
};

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
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [sheet, setSheet] = useState<LibraryPanel>(null);
  const [downloading, setDownloading] = useState<readonly SheetTarget[] | null>(null);
  const folderId = folder?.id ?? null;
  const uploads = useUploads(() => Promise.resolve({ ok: true, data: { id: folderId } }), canAdd);
  const chosen = rows.filter((row) => selected.includes(row.id));
  const one = chosen.length === 1 ? chosen[0]! : null;
  const canChange = chosen.every((row) => row.canEdit);

  async function copy() {
    if (!one) return;
    const result = await copyAction({ id: one.id });
    if (!result.ok) return toast(result.error);
    setSelected([]);
    toast("複製しました");
    router.refresh();
  }

  function toggle(rowId: string) {
    setSelected((list) =>
      list.includes(rowId) ? list.filter((item) => item !== rowId) : [...list, rowId],
    );
  }

  const choose = (
    <Button variant="primary" className="max-md:min-h-11" onClick={uploads.choose}>
      ファイルを置く
    </Button>
  );
  return (
    <div {...uploads.drop} className={`min-h-[60dvh] ${uploads.dropClass}`}>
      <PageHeader
        title={title}
        meta={restricted ? <Restricted label={restricted} /> : null}
        actions={
          <>
            {canAdd ? (
              <ActionMenu label="追加" variant="primary" closeOnSelect>
                <Button onClick={() => setSheet({ type: "doc" })}>文書を書く</Button>
                <Button onClick={() => setSheet({ type: "sheet" })}>表を作る</Button>
                <Button onClick={uploads.choose}>ファイルを置く</Button>
                <Button className="md:hidden" onClick={uploads.shoot}>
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
                </>
              ) : null}
              {folder && rows.length ? (
                <Button onClick={() => setDownloading([folder])}>ダウンロード</Button>
              ) : null}
              {folder?.canEdit ? (
                <Button onClick={() => setSheet({ type: "trash", items: [folder] })}>
                  ゴミ箱に入れる
                </Button>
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
      {notice}
      {rows.length || found ? children : null}
      {uploads.list}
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
                <input
                  type="checkbox"
                  aria-label={`${row.name}を選ぶ`}
                  checked={selected.includes(row.id)}
                  onChange={() => toggle(row.id)}
                  className="size-4 cursor-pointer accent-[var(--primary)]"
                />
              </Td>
              <Td>
                <NameLink row={row} detail={row.place} excerpt={row.excerpt} />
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
          {one?.kind === "file" ? (
            <a
              href={`/library/${one.id}/file?download=1`}
              download
              className={buttonClass({ size: "sm" })}
            >
              ダウンロード
            </a>
          ) : one?.kind === "link" ? null : (
            <Button size="sm" onClick={() => setDownloading(chosen)}>
              ダウンロード
            </Button>
          )}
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
      <DownloadSheet items={downloading} onClose={() => setDownloading(null)} />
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
