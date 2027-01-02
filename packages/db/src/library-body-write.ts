import { isDeepStrictEqual } from "node:util";
import type { Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  own,
  read,
  visible,
  type Item,
  type LibraryContext,
  type LibraryIdentity,
} from "./library";
import {
  cleanDoc,
  cleanSheet,
  docImages,
  docText,
  emptySheet,
  LIBRARY_TEMPLATES,
  sheetText,
  type LibraryDoc,
  type LibraryDocNode,
  type LibrarySheet,
  type LibraryTemplate,
} from "./library-body";
import { LIBRARY_IMAGE_MAX_BYTES, LIBRARY_IMAGE_MIMES } from "./library-rules";
import {
  audit,
  consume,
  create,
  editable,
  missing,
  write,
  type LibraryActor,
  type LibraryFileInput,
} from "./library-write-common";
import type { LibraryBody, LibraryVersion, Prisma } from "./prisma";
import type { Tx } from "./transaction";
import { userDisplayName } from "./users";

type NewItem = { parentId: string | null; name: string };
type Edit = { key: string };
const lease = 2 * 60 * 1000;
const interval = 10 * 60 * 1000;
const released = { editorId: null, editorKey: null, editingUntil: null, editingSince: null };
const person = { select: { name: true, email: true } };

export function createLibraryDoc(
  db: Db,
  user: LibraryActor,
  input: NewItem & { template: LibraryTemplate },
  now = new Date(),
) {
  return write(db, user, (ctx) => {
    if (!Object.hasOwn(LIBRARY_TEMPLATES, input.template))
      throw new SettingsError("文書の見本を選んでください");
    const body = LIBRARY_TEMPLATES[input.template];
    return create(ctx, "doc", input, { body, text: docText(body) }, null, now);
  });
}

export function createLibrarySheet(db: Db, user: LibraryActor, input: NewItem, now = new Date()) {
  return write(db, user, (ctx) => {
    const body = emptySheet(() => newId().slice(-16).toLowerCase());
    return create(ctx, "sheet", input, { body, text: sheetText(body) }, null, now);
  });
}

function content(kind: string, value: Prisma.JsonValue) {
  if (kind === "doc") return { kind, body: value as LibraryDoc } as const;
  if (kind === "sheet") return { kind, body: value as LibrarySheet } as const;
  return missing();
}

export function readLibraryBody(
  db: Db,
  user: LibraryIdentity,
  id: string,
  versionId?: string,
  now = new Date(),
) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, id);
    if (!item || (item.kind !== "doc" && item.kind !== "sheet")) return null;
    const current = await ctx.tx.libraryBody.findUnique({
      where: { itemId: id },
      include: { updater: person, editor: person },
    });
    if (!current) return null;
    const version = versionId
      ? await ctx.tx.libraryVersion.findFirst({
          where: { id: versionId, itemId: id },
          select: { body: true, createdAt: true, creator: person },
        })
      : null;
    if (versionId && !version?.body) return null;
    return {
      ...content(item.kind, version?.body ?? current.body),
      seq: current.seq,
      updatedAt: version?.createdAt ?? current.updatedAt,
      updatedBy: userDisplayName(version?.creator ?? current.updater),
      editing:
        current.editor && current.editingUntil && current.editingUntil > now
          ? {
              name: userDisplayName(current.editor),
              mine: current.editorId === ctx.actor.id,
              until: current.editingUntil,
            }
          : null,
      latestVersionMatches: current.seq === current.versionSeq,
    };
  });
}

function until(now: Date) {
  return new Date(now.getTime() + lease);
}

function matches(current: LibraryBody, ctx: LibraryContext, key: string) {
  return current.editorId === ctx.actor.id && current.editorKey === key;
}

async function editorName(ctx: LibraryContext, editorId: string) {
  return userDisplayName(
    await ctx.tx.user.findUniqueOrThrow({ where: { id: editorId }, ...person }),
  );
}

export async function snapshot(
  ctx: LibraryContext,
  current: LibraryBody,
  now: Date,
  restoredFromId?: string,
) {
  if (current.seq === current.versionSeq) return;
  const itemId = current.itemId;
  const last = await ctx.tx.libraryVersion.findFirstOrThrow({
    where: { itemId },
    orderBy: { no: "desc" },
    select: { no: true },
  });
  const id = newId();
  const no = last.no + 1;
  const createdById = current.updatedById;
  await ctx.tx.libraryVersion.create({
    data: {
      id,
      itemId,
      no,
      body: current.body as Prisma.InputJsonObject,
      createdById,
      createdAt: now,
      restoredFromId,
    },
  });
  await ctx.tx.libraryItem.update({
    where: { id: itemId },
    // Making a version is not a change: the time stays that of the last save.
    data: { currentVersionId: id, updatedAt: current.updatedAt },
  });
  await ctx.tx.libraryBody.update({ where: { itemId }, data: { versionSeq: current.seq } });
  await audit(ctx, itemId, "version", { no, restoredFromId, createdById });
  return { id, no };
}

export function startLibraryEdit(
  db: Db,
  user: LibraryActor,
  id: string,
  { key, takeOver }: Edit & { takeOver?: boolean },
  now = new Date(),
) {
  return write(db, user, async (ctx) => {
    const item = await editable(ctx, id);
    const current = await ctx.tx.libraryBody.findUnique({ where: { itemId: id } });
    if (!current) missing();
    if (!key || key.includes("\0")) throw new SettingsError("画面を読み込み直してください");
    const active = current.editingUntil && current.editingUntil > now;
    const same = matches(current, ctx, key);
    if (active && !same && current.editorId) {
      if (!takeOver)
        return {
          ok: false,
          editing: {
            name: await editorName(ctx, current.editorId),
            mine: current.editorId === ctx.actor.id,
          },
        } as const;
      await audit(ctx, id, "takeover", { previousEditorId: current.editorId });
    }
    if (!active || !same) await snapshot(ctx, current, now);
    await ctx.tx.libraryBody.update({
      where: { itemId: id },
      data: {
        editorId: ctx.actor.id,
        editorKey: key,
        editingUntil: until(now),
        editingSince: active && same ? current.editingSince : now,
      },
    });
    return { ok: true, seq: current.seq, body: content(item.kind, current.body).body } as const;
  });
}

function mapImages(doc: LibraryDoc, ids: Map<string, string>) {
  function replace(node: LibraryDocNode): LibraryDocNode[] {
    if (node.type === "image") {
      const id = ids.get(String(node.attrs?.id));
      return id ? [{ ...node, attrs: { ...node.attrs, id } }] : [];
    }
    return [{ ...node, ...(node.content ? { content: node.content.flatMap(replace) } : {}) }];
  }
  return cleanDoc({ type: "doc", content: doc.content.flatMap(replace) });
}

async function clean(ctx: LibraryContext, item: Item, value: unknown) {
  if (item.kind === "sheet") {
    const body = cleanSheet(value);
    return { body, text: sheetText(body) };
  }
  if (item.kind !== "doc") missing();
  let body = cleanDoc(value);
  const requested = docImages(body);
  if (requested.length) {
    const images = await ctx.tx.libraryImage.findMany({
      where: { itemId: item.id, id: { in: requested } },
      select: { id: true },
    });
    if (images.length !== requested.length)
      body = mapImages(body, new Map(images.map(({ id }) => [id, id])));
  }
  return { body, text: docText(body) };
}

export function saveLibraryBody(
  db: Db,
  user: LibraryActor,
  id: string,
  input: Edit & { seq: number; body: unknown },
  now = new Date(),
) {
  return write(db, user, async (ctx) => {
    const item = await visible(ctx, id);
    if (!item) return { ok: false, reason: "missing" } as const;
    if (ctx.level(item) !== "edit") missing();
    const current = await ctx.tx.libraryBody.findUnique({ where: { itemId: id } });
    if (!current) return { ok: false, reason: "missing" } as const;
    if (!matches(current, ctx, input.key)) return { ok: false, reason: "taken" } as const;
    if (current.seq !== input.seq) return { ok: false, reason: "stale" } as const;
    const data = await clean(ctx, item, input.body);
    const editingUntil = until(now);
    if (isDeepStrictEqual(current.body, data.body)) {
      await ctx.tx.libraryBody.update({ where: { itemId: id }, data: { editingUntil } });
      return { ok: true, seq: current.seq } as const;
    }
    const due = now.getTime() - current.editingSince!.getTime() >= interval;
    const updated = await ctx.tx.libraryBody.update({
      where: { itemId: id },
      data: {
        ...data,
        seq: { increment: 1 },
        updatedAt: now,
        updatedById: ctx.actor.id,
        editingUntil,
        editingSince: due ? now : current.editingSince,
      },
    });
    await ctx.tx.libraryItem.update({
      where: { id },
      data: { updatedAt: now, updatedById: ctx.actor.id },
    });
    if (due) await snapshot(ctx, updated, now);
    return { ok: true, seq: updated.seq } as const;
  });
}

export function touchLibraryEdit(
  db: Db,
  user: LibraryActor,
  id: string,
  { key }: Edit,
  now = new Date(),
) {
  return write(db, user, async (ctx) => {
    await editable(ctx, id);
    const { count } = await ctx.tx.libraryBody.updateMany({
      where: { itemId: id, editorId: ctx.actor.id, editorKey: key },
      data: { editingUntil: until(now) },
    });
    return { ok: count === 1 };
  });
}

export function endLibraryEdit(
  db: Db,
  user: LibraryActor,
  id: string,
  { key }: Edit,
  now = new Date(),
) {
  return write(db, user, async (ctx) => {
    await editable(ctx, id);
    const current = await ctx.tx.libraryBody.findUnique({ where: { itemId: id } });
    if (!current || !matches(current, ctx, key)) return;
    await snapshot(ctx, current, now);
    await ctx.tx.libraryBody.update({ where: { itemId: id }, data: released });
  });
}

export async function restoreBody(ctx: LibraryContext, item: Item, old: LibraryVersion, now: Date) {
  const current = await ctx.tx.libraryBody.findUnique({ where: { itemId: item.id } });
  if (!current || !old.body) missing();
  if (
    current.editorId &&
    current.editorId !== ctx.actor.id &&
    current.editingUntil &&
    current.editingUntil > now
  )
    throw new SettingsError((await editorName(ctx, current.editorId)) + "さんが編集中です");
  await snapshot(ctx, current, now);
  const data = await clean(ctx, item, old.body);
  const updated = await ctx.tx.libraryBody.update({
    where: { itemId: item.id },
    data: {
      ...data,
      ...released,
      seq: { increment: 1 },
      updatedAt: now,
      updatedById: ctx.actor.id,
    },
  });
  await snapshot(ctx, updated, now, old.id);
  await ctx.tx.libraryItem.update({
    where: { id: item.id },
    data: {
      updatedAt: now,
      updatedById: ctx.actor.id,
      revision: { increment: 1 },
    },
  });
  await audit(ctx, item.id, "restoreVersion", { restoredFromId: old.id });
  return { id: item.id };
}

export async function copyBody(ctx: LibraryContext, item: Item) {
  const current = await ctx.tx.libraryBody.findUniqueOrThrow({ where: { itemId: item.id } });
  const value = content(item.kind, current.body);
  if (value.kind === "sheet")
    return create(ctx, "sheet", item, { body: value.body, text: current.text }, own(item));
  const images = await ctx.tx.libraryImage.findMany({ where: { itemId: item.id } });
  const ids = new Map(images.map(({ id }) => [id, newId()]));
  const body = mapImages(value.body, ids);
  const copy = await create(ctx, "doc", item, { body, text: docText(body) }, own(item));
  if (images.length)
    await ctx.tx.libraryImage.createMany({
      data: images.map((image) => ({
        ...image,
        id: ids.get(image.id)!,
        itemId: copy.id,
        createdById: ctx.actor.id,
        createdAt: new Date(),
      })),
    });
  return copy;
}

export function addLibraryImage(
  db: Db,
  user: LibraryActor,
  {
    imageFor,
    file,
  }: {
    imageFor: string;
    file: Omit<LibraryFileInput, "originalName">;
  },
  now = new Date(),
) {
  return write(db, user, async (ctx) => {
    const item = await editable(ctx, imageFor);
    if (item.kind !== "doc") missing();
    if (
      !LIBRARY_IMAGE_MIMES.includes(file.mime) ||
      file.byteSize < 1 ||
      file.byteSize > LIBRARY_IMAGE_MAX_BYTES
    )
      throw new SettingsError("画像は10 MB以内のJPEG・PNG・WebPを選んでください");
    await consume(ctx, file, true);
    const { storageKey, sha256, mime, byteSize } = file;
    const id = newId();
    await ctx.tx.libraryImage.create({
      data: {
        id,
        itemId: imageFor,
        storageKey,
        sha256,
        mime,
        byteSize,
        createdById: ctx.actor.id,
        createdAt: now,
      },
    });
    return { id };
  });
}

export async function collectUnusedImages(tx: Tx, expired: Date) {
  const candidates = await tx.libraryImage.findMany({
    where: { createdAt: { lte: expired } },
    select: { id: true, itemId: true },
  });
  if (!candidates.length) return [];
  const itemId = { in: [...new Set(candidates.map((image) => image.itemId))] };
  const used = new Set<string>();
  for (const source of [
    ...(await tx.libraryBody.findMany({ where: { itemId }, select: { body: true } })),
    ...(await tx.libraryVersion.findMany({ where: { itemId }, select: { body: true } })),
  ]) {
    if (source.body) for (const id of docImages(source.body as LibraryDoc)) used.add(id);
  }
  const ids = candidates.filter((image) => !used.has(image.id)).map((image) => image.id);
  if (!ids.length) return [];
  const where = { id: { in: ids } };
  const files = await tx.libraryImage.findMany({ where, select: { storageKey: true } });
  await tx.libraryImage.deleteMany({ where });
  return files;
}
