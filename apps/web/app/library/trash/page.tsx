import { listLibraryTrash } from "@niho-finance/db";
import type { Metadata } from "next";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { TrashList } from "./list";

export const metadata: Metadata = { title: "ゴミ箱" };

const PAGE_SIZE = 50;

export default async function LibraryTrashPage({ searchParams }: PageProps<"/library/trash">) {
  const query = await searchParams;
  const page = Math.max(1, Number.parseInt(String(query.page ?? ""), 10) || 1);
  const user = await selfServiceIdentity("library");
  const { rows, total } = await listLibraryTrash(await db(), user, page);
  return (
    <>
      <PageHeader title="ゴミ箱" back={{ href: "/library", label: "資料" }} />
      {rows.length ? (
        <TrashList
          owner={user.role === "owner"}
          rows={rows.map((row) => ({
            id: row.id,
            kind: row.kind,
            name: row.name,
            mime: row.mime,
            inside: row.inside,
            deleted: `${formatDateTime(row.deletedAt)} · ${row.deletedBy}`,
          }))}
        />
      ) : (
        <EmptyState title="ゴミ箱は空です" />
      )}
      {total > PAGE_SIZE ? (
        <Pagination
          page={page}
          pageCount={Math.ceil(total / PAGE_SIZE)}
          total={total}
          href={(next) => `/library/trash?page=${next}`}
        />
      ) : null}
    </>
  );
}
