import type { Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  libraryInclude,
  libraryReaders,
  read,
  type Item,
  type LibraryContext,
  type LibraryIdentity,
} from "./library";
import { COMMENT_MAX, QUOTE_CONTEXT, QUOTE_MAX, type CommentAnchor } from "./library-comment-rules";
import { readLibraryNotices } from "./library-confirmation";
import { audit, missing, write, type LibraryActor } from "./library-write-common";
import { queueNotification } from "./notifications";
import type { LibraryComment } from "./prisma";
import { userDisplayName } from "./users";

type Person = { id: string; name: string };
type Comment = {
  id: string;
  author: Person;
  body: string;
  mentions: Person[];
  createdAt: Date;
  editedAt: Date | null;
  deleted: boolean;
  canEdit: boolean;
  canDelete: boolean;
};
type Thread = Comment & {
  anchor: CommentAnchor | null;
  resolvedAt: Date | null;
  resolvedBy: Person | null;
  replies: Comment[];
};
type Content = { body: string; mentions: string[] };
type AddInput = Content & {
  itemId: string;
  threadId?: string | null;
  anchor?: CommentAnchor | null;
};
const kind = "library_comment";

async function commentItem(ctx: LibraryContext, id: string) {
  const item = await ctx.tx.libraryItem.findFirst({
    where: { id, purgedAt: null, kind: { not: "folder" } },
    include: libraryInclude,
  });
  return item && ctx.level(item) !== "none" ? item : null;
}

function canDelete(ctx: LibraryContext, comment: LibraryComment) {
  return comment.authorId === ctx.actor.id || ctx.actor.role === "owner";
}

export function libraryComments(db: Db, user: LibraryIdentity, itemId: string) {
  return read(db, user, async (ctx) => {
    const item = await commentItem(ctx, itemId);
    if (!item) return null;
    const canComment = !item.deletedAt;
    const people = libraryReaders(ctx, item)
      .filter((p) => p.id !== user.id)
      .map(({ id, name }) => ({ id, name }));
    const rows = await ctx.tx.libraryComment.findMany({
      where: { itemId, OR: [{ threadId: null }, { deletedAt: null }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // Historical names are needed even after access or employment ends.
    const ids = new Set(rows.flatMap((row) => [row.authorId, ...row.mentions, row.resolvedById]));
    const users = await ctx.tx.user.findMany({
      where: { id: { in: [...ids].filter((id) => id !== null) } },
      select: { id: true, name: true, email: true },
    });
    const names = new Map(users.map((person) => [person.id, userDisplayName(person)]));
    const person = (id: string) => ({ id, name: names.get(id)! });
    const threads = new Map<string, Thread>();
    // The parent can have the same timestamp as a reply from another process.
    const replies: { threadId: string; comment: Comment }[] = [];
    for (const row of rows) {
      const { id, body, createdAt, editedAt, quote, before, after, resolvedAt, resolvedById } = row;
      const deleted = !!row.deletedAt;
      const comment: Comment = {
        id,
        author: person(row.authorId),
        body,
        mentions: row.mentions.map(person),
        createdAt,
        editedAt,
        deleted,
        canEdit: canComment && !deleted && row.authorId === user.id,
        canDelete: canComment && !deleted && canDelete(ctx, row),
      };
      if (row.threadId) {
        replies.push({ threadId: row.threadId, comment });
      } else {
        threads.set(id, {
          ...comment,
          anchor: quote === null ? null : { quote, before: before!, after: after! },
          resolvedAt,
          resolvedBy: resolvedById ? person(resolvedById) : null,
          replies: [],
        });
      }
    }
    for (const { threadId, comment } of replies) threads.get(threadId)?.replies.push(comment);
    return {
      canComment,
      people,
      threads: [...threads.values()].filter((t) => !t.deleted || t.replies.length),
    };
  });
}

async function writableItem(ctx: LibraryContext, itemId: string) {
  const item = await commentItem(ctx, itemId);
  if (!item || item.deletedAt) missing();
  return item;
}

async function writableComment(ctx: LibraryContext, id: string) {
  const comment = await ctx.tx.libraryComment.findUnique({ where: { id } });
  if (!comment || comment.deletedAt) missing();
  const item = await writableItem(ctx, comment.itemId);
  return { item, comment };
}

async function threadAt(ctx: LibraryContext, id: string, itemId?: string) {
  const thread = await ctx.tx.libraryComment.findFirst({
    where: { id, threadId: null, ...(itemId !== undefined && { itemId }) },
    include: {
      replies: { where: { deletedAt: null }, select: { id: true, authorId: true, mentions: true } },
    },
  });
  if (!thread || (thread.deletedAt && !thread.replies.length)) missing();
  return thread;
}

function content(input: Content, people: Person[]) {
  const body = input.body.trim();
  if (!body || [...body].length > COMMENT_MAX || body.includes("\0"))
    throw new SettingsError("コメントは1〜2,000字で入力してください");
  const names = new Map(people.map((p) => [p.id, p.name]));
  const mentions = [...new Set(input.mentions)].filter((id) => {
    const name = names.get(id);
    if (!name) throw new SettingsError("呼ぶ人を選び直してください");
    return body.includes("@" + name);
  });
  return { body, mentions };
}

function checkAnchor(item: Item, { threadId, anchor }: AddInput) {
  if (!anchor) return;
  if (
    threadId ||
    item.kind !== "doc" ||
    !anchor.quote ||
    [...anchor.quote].length > QUOTE_MAX ||
    [...anchor.before].length > QUOTE_CONTEXT ||
    [...anchor.after].length > QUOTE_CONTEXT ||
    [anchor.quote, anchor.before, anchor.after].some((s) => s.includes("\0"))
  )
    throw new SettingsError("引用する文字を選び直してください");
}

async function notify(
  ctx: LibraryContext,
  comment: LibraryComment,
  recipients: string[],
  people: Person[],
) {
  const allowed = new Set(people.map((p) => p.id));
  for (const recipientId of new Set(recipients)) {
    if (recipientId === ctx.actor.id || !allowed.has(recipientId)) continue;
    await queueNotification(ctx.tx, {
      recipientId,
      kind,
      eventKey: [kind, comment.id, recipientId].join(":"),
      resourceId: comment.itemId,
    });
  }
}

async function setResolved(
  ctx: LibraryContext,
  comment: LibraryComment,
  resolved: boolean,
  now: Date,
) {
  if (comment.threadId) missing();
  if (!!comment.resolvedAt === resolved) return;
  await ctx.tx.libraryComment.update({
    where: { id: comment.id },
    data: { resolvedAt: resolved ? now : null, resolvedById: resolved ? ctx.actor.id : null },
  });
  await audit(ctx, comment.itemId, resolved ? "comment.resolve" : "comment.reopen", {
    commentId: comment.id,
  });
}

export function addLibraryComment(db: Db, actor: LibraryActor, input: AddInput, now = new Date()) {
  return write(db, actor, async (ctx) => {
    const { itemId, threadId = null, anchor } = input;
    const item = await writableItem(ctx, itemId);
    checkAnchor(item, input);
    const people = libraryReaders(ctx, item);
    const { body, mentions } = content(input, people);
    const thread = threadId !== null ? await threadAt(ctx, threadId, itemId) : null;
    const previous = await ctx.tx.libraryComment.findFirst({
      where: {
        itemId,
        threadId,
        authorId: actor.id,
        body,
        deletedAt: null,
        quote: anchor?.quote ?? null,
        before: anchor?.before ?? null,
        after: anchor?.after ?? null,
        createdAt: { gte: new Date(now.getTime() - 10_000), lte: now },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (previous) return previous;
    const id = newId();
    const comment = await ctx.tx.libraryComment.create({
      data: {
        id,
        itemId,
        threadId,
        authorId: actor.id,
        body,
        mentions,
        createdAt: now,
        quote: anchor?.quote,
        before: anchor?.before,
        after: anchor?.after,
      },
    });
    await audit(ctx, itemId, "comment.add", { commentId: id, threadId });
    if (thread) await setResolved(ctx, thread, false, now);
    const participants = thread
      ? [thread, ...thread.replies].flatMap((c) => [c.authorId, ...c.mentions])
      : [item.createdById];
    await notify(ctx, comment, [...mentions, ...participants], people);
    return { id };
  });
}

export function editLibraryComment(
  db: Db,
  actor: LibraryActor,
  input: Content & { id: string },
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const { item, comment } = await writableComment(ctx, input.id);
    if (comment.authorId !== actor.id) missing();
    const people = libraryReaders(ctx, item);
    const { body, mentions } = content(input, people);
    await ctx.tx.libraryComment.update({
      where: { id: comment.id },
      data: { body, mentions, editedAt: now },
    });
    await audit(ctx, item.id, "comment.edit", { commentId: comment.id });
    await notify(
      ctx,
      comment,
      mentions.filter((id) => !comment.mentions.includes(id)),
      people,
    );
  });
}

export function deleteLibraryComment(
  db: Db,
  actor: LibraryActor,
  { id }: { id: string },
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const { comment } = await writableComment(ctx, id);
    if (!canDelete(ctx, comment)) missing();
    await ctx.tx.libraryComment.update({
      where: { id },
      data: {
        body: "",
        mentions: [],
        quote: null,
        before: null,
        after: null,
        deletedAt: now,
        deletedById: actor.id,
      },
    });
    await audit(ctx, comment.itemId, "comment.delete", { commentId: id });
  });
}

export function resolveLibraryComment(
  db: Db,
  actor: LibraryActor,
  { id, resolved }: { id: string; resolved: boolean },
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const comment = await threadAt(ctx, id);
    await writableItem(ctx, comment.itemId);
    await setResolved(ctx, comment, resolved, now);
  });
}

export async function visibleLibraryCommentNotices(
  db: Db,
  recipientId: string,
  noticeKind: string,
  ids: readonly (string | null)[],
  deliveryId?: string,
) {
  if (noticeKind !== kind) return [];
  return readLibraryNotices(db, recipientId, kind, ids, deliveryId, async (ctx, itemIds, keys) => {
    const comments = await ctx.tx.libraryComment.findMany({
      where: {
        itemId: { in: itemIds },
        id: keys ? { in: [...keys] } : undefined,
        deletedAt: null,
        item: { deletedAt: null, purgedAt: null },
      },
      select: { id: true, item: { include: libraryInclude } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return comments
      .filter(({ item }) => ctx.level(item) !== "none")
      .map(({ id, item }) => ({ id: item.id, detail: item.name, commentId: id }));
  });
}
