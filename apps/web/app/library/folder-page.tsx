import { listLibrary, listMyLibraryConfirmations, todayInJapan } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatDateTime } from "@/lib/format";
import { LibraryBrowser } from "./browser";
import { LibraryTrail } from "./trail";
import { LibraryWaiting } from "./waiting";
import { accessLabel, fileSize, libraryUrl } from "./view";

const PAGE_SIZE = 50;

export async function LibraryFolderPage({
  folderId,
  searchParams,
}: {
  folderId: string | null;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const text = (key: string) => (typeof query[key] === "string" ? query[key].trim() : "");
  const q = text("q").slice(0, 100);
  const sort = text("sort") === "updated" ? "updated" : "name";
  const within = Boolean(folderId) && text("within") === "yes";
  const page = Math.max(1, Number.parseInt(text("page"), 10) || 1);
  const user = await selfServiceIdentity("library");
  const list = await listLibrary(await db(), user, {
    folderId,
    sort,
    page,
    ...(q ? { q, within } : {}),
  });
  if (!list) notFound();
  const { folder } = list;
  const today = todayInJapan();
  const waiting =
    folderId || q || page > 1 ? [] : await listMyLibraryConfirmations(await db(), user, today);
  const url = (values: Record<string, string>) =>
    libraryUrl(folderId, {
      q,
      within: within ? "yes" : "",
      sort: sort === "updated" ? sort : "",
      ...values,
    });
  return (
    <>
      {folder ? <LibraryTrail path={folder.path} /> : null}
      <LibraryBrowser
        key={url({ page: String(page) })}
        title={folder?.name ?? "資料"}
        restricted={folder ? accessLabel(folder.access) : null}
        folder={
          folder
            ? {
                id: folder.id,
                kind: "folder",
                name: folder.name,
                note: folder.note ?? "",
                url: null,
                revision: folder.revision,
                canEdit: folder.canEdit,
              }
            : null
        }
        path={folder?.path ?? []}
        canAdd={list.canAdd}
        notice={
          waiting.length ? (
            <LibraryWaiting
              rows={waiting.map((row) => ({
                id: row.itemId,
                kind: row.kind,
                name: row.name,
                due: row.dueOn && formatDate(row.dueOn),
                overdue: row.dueOn !== null && row.dueOn < today,
              }))}
            />
          ) : null
        }
        found={Boolean(q)}
        sorts={{
          name: url({ sort: "" }),
          updated: url({ sort: "updated" }),
          current: sort,
        }}
        rows={list.rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          name: row.name,
          note: row.note ?? "",
          url: row.url,
          mime: row.mime,
          size: fileSize(row.byteSize),
          updated: `${formatDateTime(row.updatedAt)} · ${row.updatedBy}`,
          restricted: accessLabel(row.access),
          canEdit: row.canEdit,
          canCopy: row.canCopy,
          canSetAccess: row.canSetAccess,
          revision: row.revision,
          excerpt: row.excerpt ?? "",
          place: q ? row.path.map(({ name }) => name).join(" › ") : "",
        }))}
        pages={
          list.total > PAGE_SIZE ? (
            <Pagination
              page={page}
              pageCount={Math.ceil(list.total / PAGE_SIZE)}
              total={list.total}
              href={(next) => url({ page: next > 1 ? String(next) : "" })}
            />
          ) : null
        }
      >
        <form
          method="get"
          role="search"
          aria-label="資料を探す"
          className="mb-4 flex flex-wrap items-center gap-2"
        >
          {sort === "updated" ? <input type="hidden" name="sort" value={sort} /> : null}
          <Input
            name="q"
            type="search"
            aria-label="名前・説明・本文で検索"
            placeholder="名前・説明・本文で検索"
            defaultValue={q}
            maxLength={100}
            className="min-w-0 flex-1 md:w-72 md:flex-none"
          />
          {folder ? (
            <Checkbox
              id="library-within"
              name="within"
              value="yes"
              defaultChecked={within}
              label="このフォルダの中だけ"
              className="max-md:min-h-11"
            />
          ) : null}
          <Button type="submit" className="max-md:min-h-11">
            検索
          </Button>
        </form>
      </LibraryBrowser>
    </>
  );
}
