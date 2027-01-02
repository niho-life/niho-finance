import { getLibraryItem, readLibraryBody } from "@niho-finance/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { LibraryFolderPage } from "../folder-page";
import { LibraryTrail } from "../trail";
import { accessLabel, fileSize } from "../view";
import { LibraryBody } from "./body";
import type { FrameItem, FrameVersion } from "./frame";
import { LibraryItem } from "./item";

export const metadata: Metadata = { title: "資料" };

export default async function LibraryItemPage({
  params,
  searchParams,
}: PageProps<"/library/[id]">) {
  const [{ id }, query, user] = await Promise.all([
    params,
    searchParams,
    selfServiceIdentity("library"),
  ]);
  const item = await getLibraryItem(await db(), user, id);
  if (!item) notFound();
  if (item.kind === "folder")
    return <LibraryFolderPage folderId={item.id} searchParams={searchParams} />;
  const wanted = typeof query.version === "string" ? query.version : null;
  const common = {
    item: {
      id: item.id,
      kind: item.kind,
      name: item.name,
      note: item.note ?? "",
      url: item.url,
      revision: item.revision,
      canEdit: item.canEdit,
      canCopy: item.canCopy,
      canSetAccess: item.canSetAccess,
      restricted: accessLabel(item.access),
    } satisfies FrameItem,
    folderId: item.path.at(-1)?.id ?? null,
    versions: item.versions.map((row): FrameVersion => ({
      id: row.id,
      no: row.no,
      current: row.current,
      size: fileSize(row.byteSize),
      saved: `${formatDateTime(row.createdAt)} · ${row.createdBy}`,
      restoredFrom: row.restoredFromNo,
    })),
  };

  if (item.kind === "doc" || item.kind === "sheet") {
    const body = await readLibraryBody(await db(), user, id, wanted ?? undefined);
    if (!body) notFound();
    const shown = item.versions.find((row) => row.id === wanted);
    return (
      <>
        <LibraryTrail path={item.path} />
        <LibraryBody
          key={`${item.id}:${wanted ?? ""}`}
          {...common}
          shown={shown ? { id: shown.id, no: shown.no, current: shown.current } : null}
          content={body}
          seq={body.seq}
          unsaved={!body.latestVersionMatches}
          editing={body.editing && !body.editing.mine ? body.editing.name : null}
          autoStart={query.edit === "1" && item.canEdit && !wanted}
        />
      </>
    );
  }

  const version = wanted
    ? item.versions.find((row) => row.id === wanted)
    : item.versions.find((row) => row.current);
  if (item.kind === "file" && !version) notFound();
  return (
    <>
      <LibraryTrail path={item.path} />
      <LibraryItem
        key={`${item.revision}:${version?.id ?? ""}`}
        {...common}
        version={
          version
            ? {
                id: version.id,
                no: version.no,
                current: version.current,
                mime: version.mime,
                view: version.view,
              }
            : null
        }
      />
    </>
  );
}
