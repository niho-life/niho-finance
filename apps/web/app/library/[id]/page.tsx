import {
  getLibraryItem,
  libraryComments,
  libraryConfirmations,
  readLibraryBody,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatDateTime } from "@/lib/format";
import { LibraryFolderPage } from "../folder-page";
import { LibraryTrail } from "../trail";
import { accessLabel, fileSize } from "../view";
import { LibraryBody } from "./body";
import type { CommentsView, CommentView } from "./comments";
import type { ConfirmView } from "./confirm";
import type { FrameItem, FrameVersion } from "./frame";
import { LibraryItem } from "./item";
import { LibraryOffice } from "./office";
import type { VersionView } from "./preview";

export const metadata: Metadata = { title: "資料" };

type Comments = NonNullable<Awaited<ReturnType<typeof libraryComments>>>;
type Confirmations = NonNullable<Awaited<ReturnType<typeof libraryConfirmations>>>;

function commentsView(
  { canComment, people, threads }: Comments,
  target: string | null,
): CommentsView {
  const comment = (row: Comments["threads"][number]["replies"][number]): CommentView => ({
    id: row.id,
    author: row.author.name,
    at: formatDateTime(row.createdAt),
    body: row.body,
    mentions: row.mentions,
    edited: row.editedAt !== null,
    deleted: row.deleted,
    canEdit: row.canEdit,
    canDelete: row.canDelete,
  });
  return {
    canComment,
    people,
    target,
    threads: threads.map((thread) => ({
      ...comment(thread),
      anchor: thread.anchor,
      resolved:
        thread.resolvedAt &&
        `${formatDateTime(thread.resolvedAt)} ${thread.resolvedBy?.name ?? ""}が解決`,
      replies: thread.replies.map(comment),
    })),
  };
}

function confirmView(
  { mine, requests }: Confirmations,
  current: { id: string; no: number } | null,
  seq: number | null,
): ConfirmView {
  const today = todayInJapan();
  const due = (dueOn: string | null) => ({
    due: dueOn && formatDate(dueOn),
    overdue: dueOn !== null && dueOn < today,
  });
  const record = ({ versionNo, at }: { versionNo: number; at: Date }) =>
    `${versionNo} 版 · ${formatDateTime(at)}`;
  return {
    mine: mine && {
      ...due(mine.dueOn),
      by: mine.requestedBy,
      done: mine.confirmed && record(mine.confirmed),
    },
    versionId: current?.id ?? null,
    seq: current ? null : seq,
    latest: current ? `${current.no} 版` : "最新の内容",
    today,
    requests:
      requests?.map((request) => ({
        ...due(request.dueOn),
        id: request.id,
        version: `${request.versionNo} 版`,
        audience: request.audience,
        userIds: request.userIds,
        ended: request.endedAt !== null,
        outdated: request.outdated,
        remindedToday: request.remindedToday,
        confirmed: request.confirmed.map((row) => ({ name: row.name, detail: record(row) })),
        pending: request.pending.map((row) => row.name),
      })) ?? null,
  };
}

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
  const written = item.kind === "doc" || item.kind === "sheet";
  const [body, confirmations, comments] = await Promise.all([
    written ? readLibraryBody(await db(), user, id, wanted ?? undefined) : null,
    libraryConfirmations(await db(), user, id),
    libraryComments(await db(), user, id),
  ]);
  if (written && !body) notFound();
  const current = item.versions.find((row) => row.current) ?? null;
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
      confirm: confirmations && confirmView(confirmations, current, body?.seq ?? null),
      comments:
        comments &&
        commentsView(comments, typeof query.comment === "string" ? query.comment : null),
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

  if (body) {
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

  const row = item.versions.find((candidate) =>
    wanted ? candidate.id === wanted : candidate.current,
  );
  if (item.kind === "file" && !row) notFound();
  const version: VersionView | null = row
    ? { id: row.id, no: row.no, current: row.current, mime: row.mime, view: row.view }
    : null;
  return (
    <>
      <LibraryTrail path={item.path} />
      {version && row?.editor ? (
        // The same one after a save: it takes the new version in place.
        <LibraryOffice key={`${item.id}:${wanted ?? ""}`} {...common} version={version} />
      ) : (
        <LibraryItem key={`${item.revision}:${version?.id ?? ""}`} {...common} version={version} />
      )}
    </>
  );
}
