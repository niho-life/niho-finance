import { type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  ancestors,
  effective,
  inherited,
  libraryInclude,
  own,
  type Item,
  type LibraryContext,
  type LibraryIdentity,
  type LibraryPerson,
} from "./library";
import {
  LIBRARY_MAX_DEPTH,
  resolveAccess,
  type AccessSetting,
  type SelectableAccess,
  type LibraryKind,
} from "./library-rules";
import { Prisma, type LibraryVersion } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

import {
  accessData,
  checkParent,
  consume,
  create,
  editable,
  fileData,
  metadata,
  missing,
  saveMembers,
  targets,
  update,
  write,
  LibraryAccessWidens,
  LibraryVersionMoved,
  type LibraryActor,
  type LibraryFileInput,
  type LibraryMutation,
  type Metadata,
} from "./library-write-common";
import { finishConfirmation } from "./library-confirmation";
import { copyBody, restoreBody, collectUnusedImages } from "./library-body-write";
export {
  LibraryAccessWidens,
  LibraryVersionMoved,
  type LibraryActor,
  type LibraryFileInput,
} from "./library-write-common";

type Change = { parentId: string | null } | { access: SelectableAccess | null };
type Target = { ids: string[]; confirmed?: boolean };

export function createLibraryFolder(
  db: Db,
  actor: LibraryActor,
  input: Metadata & { parentId: string | null },
) {
  return write(db, actor, (ctx) => create(ctx, "folder", input));
}

export function createLibraryLink(
  db: Db,
  actor: LibraryActor,
  input: Metadata & { parentId: string | null; url: string },
) {
  return write(db, actor, (ctx) => create(ctx, "link", input));
}

export function addLibraryFile(
  db: Db,
  actor: LibraryActor,
  { parentId, file }: { parentId: string | null; file: LibraryFileInput },
) {
  return write(db, actor, async (ctx) => {
    await consume(ctx, file);
    return create(ctx, "file", { parentId, name: file.originalName }, file);
  });
}

export function copyLibraryItem(db: Db, actor: LibraryActor, id: string) {
  return write(db, actor, async (ctx) => {
    const item = await ctx.tx.libraryItem.findFirst({
      where: { id, deletedAt: null, purgedAt: null },
      include: libraryInclude,
    });
    if (!item || ctx.level(item) === "none") missing();
    if (item.kind === "folder") throw new SettingsError("フォルダは複製できません");
    if (item.kind === "doc" || item.kind === "sheet") return copyBody(ctx, item);
    const file = item.currentVersionId
      ? await ctx.tx.libraryVersion.findFirstOrThrow({
          where: { id: item.currentVersionId, itemId: id },
        })
      : undefined;
    return create(ctx, item.kind as LibraryKind, item, file && asFile(file), own(item));
  });
}

export function renameLibraryItem(
  db: Db,
  actor: LibraryActor,
  input: Metadata & { id: string; revision: number },
) {
  return write(db, actor, async (ctx) => {
    const item = await editable(ctx, input.id, input.revision);
    await update(ctx, item, metadata(item.kind as LibraryKind, input), "rename");
  });
}

function asFile(version: LibraryVersion): LibraryFileInput {
  const { storageKey, originalName, mime, byteSize, sha256 } = version;
  if (!storageKey || !originalName || !mime || !byteSize || !sha256) missing();
  return { storageKey, originalName, mime, byteSize, sha256 };
}

async function addVersion(
  ctx: LibraryContext,
  item: Item,
  file: LibraryFileInput,
  restoredFromId?: string,
  edited = false,
) {
  if (item.kind !== "file" || !item.currentVersionId) missing();
  const current = await ctx.tx.libraryVersion.findFirstOrThrow({
    where: { id: item.currentVersionId, itemId: item.id },
  });
  const id = newId();
  const no = current.no + 1;
  await ctx.tx.libraryVersion.create({
    data: { ...fileData(file), id, no, itemId: item.id, createdById: ctx.actor.id, restoredFromId },
  });
  await update(ctx, item, { currentVersionId: id }, "version", {
    no,
    restoredFromId,
    ...(edited ? { edited: true } : {}),
  });
  return { id: item.id, versionId: id };
}

export function replaceLibraryFile(
  db: Db,
  actor: LibraryActor,
  id: string,
  file: LibraryFileInput,
  revision: number,
) {
  return write(db, actor, async (ctx) => {
    const item = await editable(ctx, id, revision);
    await consume(ctx, file);
    await addVersion(ctx, item, file);
    return { id: item.id };
  });
}

async function editableVersion(ctx: LibraryContext, id: string, versionId: string) {
  const item = await editable(ctx, id);
  if (item.kind !== "file") missing();
  if (item.currentVersionId !== versionId) throw new LibraryVersionMoved();
  return item;
}

export function saveLibraryFileEdit(
  db: Db,
  actor: LibraryActor,
  id: string,
  file: LibraryFileInput,
  versionId: string,
) {
  return write(db, actor, async (ctx) => {
    const item = await editableVersion(ctx, id, versionId);
    await consume(ctx, file, true);
    const saved = await addVersion(ctx, item, file, undefined, true);
    return { versionId: saved.versionId };
  });
}

export function restoreLibraryVersion(
  db: Db,
  actor: LibraryActor,
  id: string,
  versionId: string,
  revision: number,
  now = new Date(),
) {
  return write(db, actor, async (ctx) => {
    const item = await editable(ctx, id, revision);
    const old = await ctx.tx.libraryVersion.findFirst({ where: { id: versionId, itemId: id } });
    if (!old) missing();
    if (item.kind === "doc" || item.kind === "sheet") return restoreBody(ctx, item, old, now);
    await addVersion(ctx, item, asFile(old), old.id);
    return { id: item.id };
  });
}

function validateSetting(ctx: LibraryContext, setting: AccessSetting | null) {
  if (!setting) return;
  const { read, edit, members } = setting;
  const ids = new Set(members.map((m) => m.userId));
  if (
    !["all", "office", "people"].includes(read) ||
    ids.size !== members.length ||
    members.some((m) => !ctx.people.some((p) => p.id === m.userId)) ||
    (read !== "people" && edit !== "people" && members.length > 0)
  )
    throw new SettingsError("選んだ人を確認してください");
}

function addedPeople(ctx: LibraryContext, items: Item[], next: (item: Item) => AccessSetting) {
  const added = new Map<string, LibraryPerson>();
  for (const item of items) {
    const before = effective(ctx.folders, item);
    const after = next(item);
    for (const p of ctx.people) {
      const user = { ...p, active: true, payslipOnly: false };
      if (resolveAccess(before, user) === "none" && resolveAccess(after, user) !== "none")
        added.set(p.id, p);
    }
  }
  return [...added.values()].map(({ id, name }) => ({ id, name }));
}

function confirm(added: { id: string; name: string }[], confirmed?: boolean) {
  if (added.length && !confirmed) throw new LibraryAccessWidens(added);
}

async function preview(ctx: LibraryContext, ids: string[], change: Change) {
  const items = await targets(ctx, ids);
  if ("parentId" in change) {
    await checkParent(ctx, change.parentId, items);
    const setting = inherited(ctx.folders, change.parentId).setting;
    return {
      items,
      added: addedPeople(
        ctx,
        items.filter((i) => !own(i)),
        () => setting,
      ),
    };
  }
  if (!items.every(ctx.canSet)) missing();
  validateSetting(ctx, change.access);
  const folders = new Map(ctx.folders);
  for (const item of items) {
    if (item.kind === "folder")
      folders.set(item.id, {
        ...item,
        ...accessData(change.access),
        members: change.access?.members ?? [],
      });
  }
  return {
    items,
    added: addedPeople(ctx, items, (i) => change.access ?? inherited(folders, i.parentId).setting),
  };
}

export function previewLibraryAccess(
  db: Db,
  user: LibraryIdentity,
  { ids, change }: { ids: string[]; change: Change },
) {
  return write(db, user, async (ctx) => ({ added: (await preview(ctx, ids, change)).added }));
}

export function moveLibraryItems(
  db: Db,
  actor: LibraryActor,
  { ids, parentId, confirmed }: Target & { parentId: string | null },
) {
  return write(db, actor, async (ctx) => {
    const { items, added } = await preview(ctx, ids, { parentId });
    confirm(added, confirmed);
    for (const item of items) await update(ctx, item, { parentId }, "move", { parentId });
  });
}

export function setLibraryAccess(
  db: Db,
  actor: LibraryActor,
  { ids, access, confirmed }: Target & { access: SelectableAccess | null },
) {
  return write(db, actor, async (ctx) => {
    const { items, added } = await preview(ctx, ids, { access });
    confirm(added, confirmed);
    for (const item of items) {
      await saveMembers(ctx, item.id, access);
      await update(ctx, item, accessData(access), "access", { access });
    }
  });
}
async function subtree(ctx: LibraryContext, ids: string[], trash: boolean) {
  const roots = await targets(ctx, ids, trash);
  const groups = new Map(roots.map((i) => [i.id, i.id]));
  const items = [...roots];
  let parents = ids;
  while (parents.length) {
    const children = await ctx.tx.libraryItem.findMany({
      where: { parentId: { in: parents }, deletedAt: trash ? { not: null } : null, purgedAt: null },
      include: libraryInclude,
    });
    parents = [];
    for (const child of children) {
      const root = groups.get(child.parentId!)!;
      if (
        groups.has(child.id) ||
        (trash && child.trashRootId !== roots.find((i) => i.id === root)?.trashRootId)
      )
        continue;
      if (ctx.level(child) !== "edit") missing();
      groups.set(child.id, root);
      items.push(child);
      parents.push(child.id);
    }
  }
  return { items, groups };
}

export function trashLibraryItems(db: Db, actor: LibraryActor, ids: string[]) {
  return write(db, actor, async (ctx) => {
    const { items, groups } = await subtree(ctx, ids, false);
    const deletedAt = new Date();
    for (const item of items) {
      const root =
        ancestors(ctx.folders, item.parentId)
          .reverse()
          .find((f) => ids.includes(f.id))?.id ?? groups.get(item.id)!;
      await update(
        ctx,
        item,
        {
          deletedAt,
          deletedById: ctx.actor.id,
          trashRootId: root,
          trashSetting: own(item) ? Prisma.DbNull : effective(ctx.folders, item),
        },
        "trash",
        { root },
      );
    }
  });
}

export function restoreLibraryItems(
  db: Db,
  actor: LibraryActor,
  ids: string[],
  { confirmed }: { confirmed?: boolean },
) {
  return write(db, actor, async (ctx) => {
    const { items } = await subtree(ctx, ids, true);
    const restoring = new Map(items.map((i) => [i.id, i]));
    const destination = new Map<
      string,
      { parentId: string | null; setting: AccessSetting | null }
    >();
    for (const item of items) {
      const parentId = item.parentId;
      const detached = !!parentId && !restoring.has(parentId) && !ctx.folders.has(parentId);
      const setting = own(item) ?? (detached ? effective(ctx.folders, item) : null);
      destination.set(item.id, { parentId: detached ? null : parentId, setting });
    }
    const folders = new Map(ctx.folders);
    for (const item of items) {
      if (item.kind !== "folder") continue;
      const { parentId, setting } = destination.get(item.id)!;
      folders.set(item.id, {
        ...item,
        parentId,
        ...accessData(setting),
        members: setting?.members ?? [],
        trashSetting: null,
      });
    }
    for (const item of items) {
      const path = ancestors(folders, destination.get(item.id)!.parentId);
      if (path.length + (item.kind === "folder" ? 1 : 0) > LIBRARY_MAX_DEPTH)
        throw new SettingsError("フォルダは8階層までです");
    }
    const added = addedPeople(ctx, items, (i) => {
      const { parentId, setting } = destination.get(i.id)!;
      return setting ?? inherited(folders, parentId).setting;
    });
    confirm(added, confirmed);
    for (const item of items) {
      const { parentId, setting } = destination.get(item.id)!;
      if (setting && !own(item)) await saveMembers(ctx, item.id, setting);
      await update(
        ctx,
        item,
        {
          parentId,
          ...accessData(setting),
          deletedAt: null,
          deletedById: null,
          trashRootId: null,
          trashSetting: Prisma.DbNull,
        },
        "restore",
        { parentId },
      );
    }
  });
}

export function purgeLibraryItems(db: Db, actor: LibraryActor, ids: string[]) {
  return write(db, actor, async (ctx) => {
    if (ctx.actor.role !== "owner") missing();
    const { items } = await subtree(ctx, ids, true);
    return purgeItems(ctx, items);
  });
}

export async function purgeItems(
  ctx: LibraryMutation,
  items: Pick<Item, "id" | "deletedAt" | "deletedById" | "trashRootId">[],
) {
  const itemId = { in: items.map((i) => i.id) };
  await ctx.tx.libraryLink.deleteMany({ where: { itemId } });
  await ctx.tx.libraryComment.deleteMany({ where: { itemId, threadId: { not: null } } });
  await ctx.tx.libraryComment.deleteMany({ where: { itemId } });
  const files = await ctx.tx.libraryVersion.findMany({
    where: { itemId, storageKey: { not: null } },
    select: { storageKey: true },
    distinct: ["storageKey"],
  });
  const images = await ctx.tx.libraryImage.findMany({
    where: { itemId },
    select: { storageKey: true },
  });
  const purgedAt = new Date();
  const requests = await ctx.tx.libraryConfirmationRequest.findMany({
    where: { itemId, endedAt: null },
    select: { id: true, itemId: true },
  });
  for (const request of requests) await finishConfirmation(ctx, request, [], purgedAt);
  for (const item of items) {
    await saveMembers(ctx, item.id, null);
    await update(
      ctx,
      item,
      {
        name: "",
        searchText: "",
        note: null,
        url: null,
        parentId: null,
        currentVersionId: null,
        ...accessData(null),
        trashSetting: Prisma.DbNull,
        customerId: null,
        dealId: null,
        deletedAt: item.deletedAt ?? purgedAt,
        deletedById: item.deletedById ?? ctx.actor.id,
        trashRootId: item.trashRootId ?? item.id,
        purgedAt,
        purgedById: ctx.actor.id,
      },
      "purge",
    );
  }
  await ctx.tx.libraryBody.deleteMany({ where: { itemId } });
  await ctx.tx.libraryImage.deleteMany({ where: { itemId } });
  await ctx.tx.libraryVersion.updateMany({
    where: { itemId, storageKey: { not: null } },
    data: { storageKey: "", originalName: "" },
  });
  await ctx.tx.libraryVersion.updateMany({
    where: { itemId, body: { not: Prisma.DbNull } },
    data: { body: Prisma.DbNull },
  });
  return { keys: await queueUnusedKeys(ctx.tx, [...files, ...images]) };
}

async function queueUnusedKeys(
  tx: Prisma.TransactionClient,
  files: { storageKey: string | null }[],
) {
  const keys: string[] = [];
  for (const storageKey of new Set(files.map((f) => f.storageKey))) {
    if (!storageKey) continue;
    if (
      (await tx.libraryVersion.findFirst({ where: { storageKey }, select: { id: true } })) ||
      (await tx.libraryImage.findFirst({ where: { storageKey }, select: { id: true } }))
    )
      continue;
    await tx.libraryPending.create({ data: { storageKey } });
    keys.push(storageKey);
  }
  return keys;
}

export function reserveLibraryUpload(
  db: Db,
  actor: LibraryActor,
  storageKey: string,
  target:
    | { parentId: string | null }
    | { itemId: string; revision: number }
    | { imageFor: string }
    | { itemId: string; versionId: string },
) {
  return write(db, actor, async (ctx) => {
    if ("imageFor" in target) {
      const item = await editable(ctx, target.imageFor);
      if (item.kind !== "doc") missing();
    } else if ("versionId" in target) {
      await editableVersion(ctx, target.itemId, target.versionId);
    } else if ("itemId" in target) {
      const item = await editable(ctx, target.itemId, target.revision);
      if (item.kind !== "file") missing();
    } else if (!ctx.canAdd(target.parentId)) missing();
    await ctx.tx.libraryPending.create({ data: { storageKey, uploaderId: ctx.actor.id } });
  });
}

export async function discardLibraryUpload(
  db: Db,
  actor: LibraryActor,
  storageKey: string,
  remove: (key: string) => Promise<void>,
) {
  const { count } = await db.libraryPending.updateMany({
    where: { storageKey, uploaderId: actor.id },
    data: { uploaderId: null },
  });
  if (count) await removeLibraryFiles(db, remove, [storageKey]);
}

export async function removeLibraryFiles(
  db: Db,
  remove: (key: string) => Promise<void>,
  keys?: string[],
  now = new Date(),
) {
  const expired = new Date(now.getTime() - 86400000);
  if (!keys)
    await runInTransaction(db, async (tx) => {
      await lockSettings(tx, "library");
      const unused = await collectUnusedImages(tx, expired);
      await queueUnusedKeys(tx, unused);
    });
  const pending = await db.libraryPending.findMany({
    where: keys
      ? { storageKey: { in: keys }, uploaderId: null }
      : { OR: [{ uploaderId: null }, { createdAt: { lt: expired } }] },
  });
  let failed = 0;
  for (const { storageKey } of pending) {
    try {
      await runInTransaction(db, async (tx) => {
        const [row] = await tx.$queryRaw<
          { storage_key: string }[]
        >`SELECT storage_key FROM library_pending WHERE storage_key=${storageKey} FOR UPDATE`;
        if (!row) return;
        await remove(storageKey);
        await tx.libraryPending.delete({ where: { storageKey } });
      });
    } catch {
      failed++;
    }
  }
  return { failed };
}
