import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  ancestors,
  effective,
  inherited,
  libraryContext,
  libraryInclude,
  LIBRARY_MISSING,
  own,
  type Item,
  type LibraryContext,
  type LibraryIdentity,
  type LibraryPerson,
} from "./library";
import {
  LIBRARY_MAX_DEPTH,
  libraryNameProblem,
  resolveAccess,
  type AccessSetting,
  type LibraryKind,
} from "./library-rules";
import { Prisma, type LibraryVersion } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

export type LibraryActor = LibraryIdentity & { email?: string };
export type LibraryFileInput = Pick<
  LibraryVersion,
  "mime" | "byteSize" | "originalName" | "sha256" | "storageKey"
>;

type Change = { parentId: string | null } | { access: AccessSetting | null };
type Target = { ids: string[]; confirmed?: boolean };
type Metadata = { name: string; note?: string | null; url?: string | null };

export class LibraryAccessWidens extends SettingsError {
  constructor(readonly added: { id: string; name: string }[]) {
    super("新しく閲覧できる人がいます。確認してください");
  }
}

function missing(): never {
  throw new SettingsError(LIBRARY_MISSING);
}

async function write<T>(db: Db, user: LibraryActor, fn: (ctx: LibraryContext) => Promise<T>) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "library");
    const ctx = await libraryContext(tx, user);
    if (!ctx) missing();
    return fn(ctx);
  });
}

async function audit(ctx: LibraryContext, id: string, action: string, after: unknown = {}) {
  const actor = await ctx.tx.user.findUniqueOrThrow({
    where: { id: ctx.actor.id },
    select: { email: true },
  });
  await appendAuditLog(ctx.tx, {
    actor: actor.email,
    entity: "library",
    entityId: id,
    action: "library." + action,
    after,
  });
}

async function targets(ctx: LibraryContext, ids: string[], trash = false) {
  const items = await ctx.tx.libraryItem.findMany({
    where: { id: { in: ids }, deletedAt: trash ? { not: null } : null, purgedAt: null },
    include: libraryInclude,
  });
  if (!items.length || items.length !== ids.length || items.some((i) => ctx.level(i) !== "edit"))
    missing();
  return items;
}

async function editable(ctx: LibraryContext, id: string, revision?: number) {
  const [item] = await targets(ctx, [id]);
  if (!item) missing();
  if (revision !== undefined && item.revision !== revision)
    throw new SettingsError("資料が変更されています。画面を読み込み直してください");
  return item;
}

function metadata(kind: LibraryKind, input: Metadata) {
  const name = input.name.trim();
  const problem = libraryNameProblem(name);
  if (problem) throw new SettingsError(problem);
  const note = input.note?.trim() || null;
  if (note && ([...note].length > 2000 || note.includes("\0")))
    throw new SettingsError("説明は2,000字以内で入力してください");
  let url: string | null = null;
  if (kind === "link") {
    try {
      const link = new URL(input.url ?? "");
      if (link.protocol === "https:" && !link.username && !link.password) url = link.href;
    } catch {
      /* Invalid URLs are reported below. */
    }
    if (!url) throw new SettingsError("https で始まるリンクを入力してください");
  }
  return { name, note, url, searchText: [name, note].join("\n") };
}

function accessData(setting: AccessSetting | null) {
  return { readScope: setting?.read ?? null, editScope: setting?.edit ?? null };
}

async function saveMembers(ctx: LibraryContext, id: string, setting: AccessSetting | null) {
  await ctx.tx.libraryMember.deleteMany({ where: { itemId: id } });
  if (setting?.members.length)
    await ctx.tx.libraryMember.createMany({
      data: setting.members.map((m) => ({ ...m, itemId: id })),
    });
}

async function checkParent(
  ctx: LibraryContext,
  parentId: string | null,
  items: Item[],
  newFolder = false,
) {
  if (!ctx.canAdd(parentId)) missing();
  const path = ancestors(ctx.folders, parentId);
  for (const folder of path) {
    await ctx.tx.$queryRaw`SELECT id FROM library_item WHERE id=${folder.id} FOR UPDATE`;
  }
  const moving = new Set(items.map((i) => i.id));
  if (path.some((f) => moving.has(f.id))) throw new SettingsError("フォルダを自分の中に移せません");
  let height = newFolder ? 1 : 0;
  for (const folder of ctx.folders.values()) {
    const chain = [folder, ...ancestors(ctx.folders, folder.parentId)];
    const root = chain.findIndex((f) => moving.has(f.id));
    if (root >= 0) height = Math.max(height, root + 1);
  }
  if (path.length + height > LIBRARY_MAX_DEPTH) throw new SettingsError("フォルダは8階層までです");
}

async function consume(ctx: LibraryContext, file: LibraryFileInput) {
  const reservation = await ctx.tx.libraryPending.findUnique({
    where: { storageKey: file.storageKey },
  });
  if (reservation) {
    if (reservation.uploaderId !== ctx.actor.id) missing();
    await ctx.tx.libraryPending.delete({ where: { storageKey: file.storageKey } });
  }
  if (
    await ctx.tx.libraryVersion.findFirst({
      where: { storageKey: file.storageKey },
      select: { id: true },
    })
  )
    missing();
}

function fileData(file: LibraryFileInput) {
  const { storageKey, sha256, mime, byteSize, originalName } = file;
  return { storageKey, sha256, mime, byteSize, originalName };
}

async function create(
  ctx: LibraryContext,
  kind: LibraryKind,
  input: Metadata & { parentId: string | null },
  file?: LibraryFileInput,
  setting: AccessSetting | null = null,
) {
  await checkParent(ctx, input.parentId, [], kind === "folder");
  const id = newId();
  const currentVersionId = file ? newId() : null;
  const createdById = ctx.actor.id;
  await ctx.tx.libraryItem.create({
    data: {
      id,
      kind,
      parentId: input.parentId,
      ...metadata(kind, input),
      ...accessData(setting),
      currentVersionId,
      createdById,
      updatedById: createdById,
    },
  });
  if (setting) await saveMembers(ctx, id, setting);
  if (file && currentVersionId)
    await ctx.tx.libraryVersion.create({
      data: { ...fileData(file), id: currentVersionId, itemId: id, no: 1, createdById },
    });
  await audit(ctx, id, "create", { kind, parentId: input.parentId });
  return { id };
}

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
    const file = item.currentVersionId
      ? await ctx.tx.libraryVersion.findFirstOrThrow({
          where: { id: item.currentVersionId, itemId: id },
        })
      : undefined;
    return create(ctx, item.kind as LibraryKind, item, file, own(item));
  });
}

async function update(
  ctx: LibraryContext,
  item: Item,
  data: Prisma.LibraryItemUncheckedUpdateInput,
  action: string,
  after: unknown = {},
) {
  await ctx.tx.libraryItem.update({
    where: { id: item.id },
    data: { ...data, revision: { increment: 1 }, updatedById: ctx.actor.id },
  });
  await audit(ctx, item.id, action, after);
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

async function addVersion(
  ctx: LibraryContext,
  item: Item,
  file: LibraryFileInput,
  restoredFromId?: string,
) {
  if (!item.currentVersionId) missing();
  const current = await ctx.tx.libraryVersion.findFirstOrThrow({
    where: { id: item.currentVersionId, itemId: item.id },
  });
  const id = newId();
  const no = current.no + 1;
  await ctx.tx.libraryVersion.create({
    data: { ...fileData(file), id, no, itemId: item.id, createdById: ctx.actor.id, restoredFromId },
  });
  await update(ctx, item, { currentVersionId: id }, "version", { no, restoredFromId });
  return { id: item.id };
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
    return addVersion(ctx, item, file);
  });
}

export function restoreLibraryVersion(
  db: Db,
  actor: LibraryActor,
  id: string,
  versionId: string,
  revision: number,
) {
  return write(db, actor, async (ctx) => {
    const item = await editable(ctx, id, revision);
    const old = await ctx.tx.libraryVersion.findFirst({ where: { id: versionId, itemId: id } });
    if (!old) missing();
    return addVersion(ctx, item, old, old.id);
  });
}

function validateSetting(ctx: LibraryContext, setting: AccessSetting | null) {
  if (!setting) return;
  const { read, edit, members } = setting;
  const ids = new Set(members.map((m) => m.userId));
  if (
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
  { ids, access, confirmed }: Target & { access: AccessSetting | null },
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
    const itemId = { in: items.map((i) => i.id) };
    const files = await ctx.tx.libraryVersion.findMany({
      where: { itemId },
      select: { storageKey: true },
      distinct: ["storageKey"],
    });
    const purgedAt = new Date();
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
          purgedAt,
          purgedById: ctx.actor.id,
        },
        "purge",
      );
    }
    await ctx.tx.libraryVersion.updateMany({
      where: { itemId },
      data: { storageKey: "", originalName: "" },
    });
    const keys: string[] = [];
    for (const { storageKey } of files) {
      if (await ctx.tx.libraryVersion.findFirst({ where: { storageKey }, select: { id: true } }))
        continue;
      await ctx.tx.libraryPending.create({ data: { storageKey } });
      keys.push(storageKey);
    }
    return { keys };
  });
}

export function reserveLibraryUpload(
  db: Db,
  actor: LibraryActor,
  storageKey: string,
  target: { parentId: string | null } | { itemId: string; revision: number },
) {
  return write(db, actor, async (ctx) => {
    if ("itemId" in target) {
      const item = await editable(ctx, target.itemId, target.revision);
      if (item.kind !== "file") missing();
    } else if (!ctx.canAdd(target.parentId)) missing();
    await ctx.tx.libraryPending.create({ data: { storageKey, uploaderId: ctx.actor.id } });
  });
}

export async function removeLibraryFiles(
  db: Db,
  remove: (key: string) => Promise<void>,
  keys?: string[],
) {
  const expired = new Date(Date.now() - 86400000);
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
