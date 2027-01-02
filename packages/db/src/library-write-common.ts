import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  ancestors,
  fixedFolder,
  libraryContext,
  libraryInclude,
  LIBRARY_MISSING,
  type Item,
  type LibraryContext,
  type LibraryIdentity,
} from "./library";
import {
  LIBRARY_MAX_DEPTH,
  libraryNameProblem,
  type AccessSetting,
  type LibraryKind,
} from "./library-rules";
import type { Prisma, LibraryVersion } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

export type LibraryMutation = {
  tx: LibraryContext["tx"];
  actor: { id: string; apiActor?: string };
};
export type LibraryActor = LibraryIdentity & { email?: string };
export type LibraryFileInput = RequiredFile<
  LibraryVersion,
  "mime" | "byteSize" | "originalName" | "sha256" | "storageKey"
>;

type RequiredFile<T, K extends keyof T> = { [P in K]: NonNullable<T[P]> };
export type Metadata = { name: string; note?: string | null; url?: string | null };

export class LibraryVersionMoved extends SettingsError {
  constructor() {
    super("ほかの人が先に保存しました");
  }
}

export class LibraryAccessWidens extends SettingsError {
  constructor(readonly added: { id: string; name: string }[]) {
    super("新しく閲覧できる人がいます。確認してください");
  }
}

export function missing(): never {
  throw new SettingsError(LIBRARY_MISSING);
}

export async function write<T>(
  db: Db,
  user: LibraryActor,
  fn: (ctx: LibraryContext) => Promise<T>,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "library");
    const ctx = await libraryContext(tx, user);
    if (!ctx) missing();
    return fn(ctx);
  });
}

export async function audit(ctx: LibraryMutation, id: string, action: string, after: unknown = {}) {
  const actor =
    ctx.actor.apiActor ??
    (
      await ctx.tx.user.findUniqueOrThrow({
        where: { id: ctx.actor.id },
        select: { email: true },
      })
    ).email;
  await appendAuditLog(ctx.tx, {
    actor,
    entity: "library",
    entityId: id,
    action: "library." + action,
    after,
  });
}

export async function update(
  ctx: LibraryMutation,
  item: Pick<Item, "id">,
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

export async function targets(ctx: LibraryContext, ids: string[], trash = false) {
  const items = await ctx.tx.libraryItem.findMany({
    where: { id: { in: ids }, deletedAt: trash ? { not: null } : null, purgedAt: null },
    include: libraryInclude,
  });
  if (
    !items.length ||
    items.length !== ids.length ||
    items.some((i) => fixedFolder(i) || ctx.level(i) !== "edit")
  )
    missing();
  return items;
}

export async function editable(ctx: LibraryContext, id: string, revision?: number) {
  const [item] = await targets(ctx, [id]);
  if (!item) missing();
  if (revision !== undefined && item.revision !== revision)
    throw new SettingsError("資料が変更されています。画面を読み込み直してください");
  return item;
}

export function metadata(kind: LibraryKind, input: Metadata) {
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

export function accessData(setting: AccessSetting | null) {
  return { readScope: setting?.read ?? null, editScope: setting?.edit ?? null };
}

export async function saveMembers(
  ctx: Pick<LibraryContext, "tx">,
  id: string,
  setting: AccessSetting | null,
) {
  await ctx.tx.libraryMember.deleteMany({ where: { itemId: id } });
  if (setting?.members.length)
    await ctx.tx.libraryMember.createMany({
      data: setting.members.map((m) => ({ ...m, itemId: id })),
    });
}

export async function checkParent(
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

export async function consume(
  ctx: LibraryContext,
  file: Pick<LibraryFileInput, "storageKey">,
  requireReservation = false,
) {
  const reservation = await ctx.tx.libraryPending.findUnique({
    where: { storageKey: file.storageKey },
  });
  if (!reservation && requireReservation) missing();
  if (reservation) {
    if (reservation.uploaderId !== ctx.actor.id) missing();
    await ctx.tx.libraryPending.delete({ where: { storageKey: file.storageKey } });
  }
  if (
    (await ctx.tx.libraryImage.findFirst({
      where: { storageKey: file.storageKey },
      select: { id: true },
    })) ||
    (await ctx.tx.libraryVersion.findFirst({
      where: { storageKey: file.storageKey },
      select: { id: true },
    }))
  )
    missing();
}

export function fileData(file: LibraryFileInput) {
  const { storageKey, sha256, mime, byteSize, originalName } = file;
  return { storageKey, sha256, mime, byteSize, originalName };
}

export async function create(
  ctx: LibraryContext,
  kind: LibraryKind,
  input: Metadata & { parentId: string | null },
  content?: LibraryFileInput | { body: Prisma.InputJsonObject; text: string },
  setting: AccessSetting | null = null,
  now = new Date(),
) {
  await checkParent(ctx, input.parentId, [], kind === "folder");
  const id = newId();
  const currentVersionId = content ? newId() : null;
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
      updatedAt: now,
      createdAt: now,
    },
  });
  if (setting) await saveMembers(ctx, id, setting);
  if (content && currentVersionId) {
    const version = "body" in content ? { body: content.body } : fileData(content);
    await ctx.tx.libraryVersion.create({
      data: { ...version, id: currentVersionId, itemId: id, no: 1, createdById, createdAt: now },
    });
    if ("body" in content)
      await ctx.tx.libraryBody.create({
        data: { ...content, itemId: id, updatedAt: now, updatedById: createdById },
      });
  }
  await audit(ctx, id, "create", { kind, parentId: input.parentId });
  return { id };
}
