import type { Db } from "./audit";
import { enabledFeatures, featureColumns } from "./company-features";
import { toDbDate, todayInJapan } from "./dates";
import {
  LIBRARY_FORMATS,
  LIBRARY_PAGE_SIZE,
  libraryEditor,
  resolveAccess,
  type AccessSetting,
  type LibraryKind,
  type LibraryUser,
  type ReadScope,
} from "./library-rules";
import { Prisma, type LibraryItem } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";
import { canHandleCustomers, userDisplayName } from "./users";

export type LibraryIdentity =
  LibraryUser | { id: string; role: LibraryUser["role"]; payrollOnly?: boolean };
export const LIBRARY_MISSING = "資料が見つかりません。画面を読み込み直してください";
export const LIBRARY_DEFAULT: AccessSetting = { read: "all", edit: "readers", members: [] };

export async function libraryPeople(db: Db, today = todayInJapan(), customersEnabled?: boolean) {
  customersEnabled ??= enabledFeatures(
    await db.company.findFirst({
      select: featureColumns,
      orderBy: { createdAt: "asc" },
    }),
  ).customers;
  const people = await db.user.findMany({
    where: {
      isActive: true,
      OR: [
        { employee: null },
        {
          employee: {
            isActive: true,
            OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(today) } }],
          },
        },
      ],
    },
    select: { id: true, name: true, email: true, role: true, customerAccess: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return people.map((person) => ({
    id: person.id,
    name: userDisplayName(person),
    role: person.role,
    customers: customersEnabled && canHandleCustomers(person),
  }));
}

export type LibraryPerson = Awaited<ReturnType<typeof libraryPeople>>[number];

export const libraryInclude = {
  members: { select: { userId: true, canEdit: true } },
  updater: { select: { name: true, email: true } },
  deleter: { select: { name: true, email: true } },
} satisfies Prisma.LibraryItemInclude;

export type Item = Prisma.LibraryItemGetPayload<{ include: typeof libraryInclude }>;

export function fixedFolder(item: Pick<LibraryItem, "customerRoot" | "customerId" | "dealId">) {
  return item.customerRoot || item.customerId !== null || item.dealId !== null;
}

export function own(item: Item): AccessSetting | null {
  return item.readScope
    ? {
        read: item.readScope as ReadScope,
        edit: item.editScope as AccessSetting["edit"],
        members: item.members,
      }
    : null;
}

export function ancestors(folders: Map<string, Item>, id: string | null) {
  const path: Item[] = [];
  while (id) {
    const folder = folders.get(id);
    if (!folder || path.includes(folder)) break;
    path.push(folder);
    id = folder.parentId;
  }
  return path;
}

export function inherited(folders: Map<string, Item>, parentId: string | null) {
  for (const folder of ancestors(folders, parentId)) {
    const setting = own(folder);
    if (setting) return { folder, setting };
  }
  return { folder: null, setting: LIBRARY_DEFAULT };
}

export function effective(folders: Map<string, Item>, item: Item) {
  return (
    own(item) ??
    (item.trashSetting as AccessSetting | null) ??
    inherited(folders, item.parentId).setting
  );
}

export async function libraryScope(tx: Tx, today = todayInJapan()) {
  const company = await tx.company.findFirst({
    select: featureColumns,
    orderBy: { createdAt: "asc" },
  });
  const features = enabledFeatures(company);
  if (!features.library) return null;
  const people = await libraryPeople(tx, today, features.customers);
  const folders = new Map(
    (
      await tx.libraryItem.findMany({
        where: { kind: "folder", deletedAt: null },
        include: libraryInclude,
      })
    ).map((item) => [item.id, item]),
  );
  return { tx, people, folders, customersEnabled: features.customers };
}

export async function libraryContext(tx: Tx, user: LibraryIdentity, today = todayInJapan()) {
  if (
    ("active" in user && (!user.active || user.payslipOnly)) ||
    ("payrollOnly" in user && user.payrollOnly)
  )
    return null;
  const scope = await libraryScope(tx, today);
  if (!scope) return null;
  const { people, folders } = scope;
  const person = people.find((p) => p.id === user.id && p.role === user.role);
  const api = "apiActor" in user && user.apiActor;
  if (!api && !person) return null;
  const actor: LibraryUser =
    api && "customers" in user
      ? { ...user, customers: scope.customersEnabled && user.customers }
      : { ...person!, active: true, payslipOnly: false };
  const customerFolders = new Set<string>();
  if (actor.apiActor && actor.customers)
    for (const folder of folders.values()) {
      if (ancestors(folders, folder.id).some((f) => f.customerRoot)) customerFolders.add(folder.id);
    }
  const level = (item: Item) => {
    const setting = effective(folders, item);
    if (
      actor.apiActor &&
      setting.read === "customers" &&
      !item.customerRoot &&
      !customerFolders.has(item.parentId ?? "")
    )
      return "none";
    return resolveAccess(setting, actor);
  };
  const canAdd = (id: string | null) =>
    id === null
      ? resolveAccess(null, actor) === "edit"
      : !!folders.get(id) && level(folders.get(id)!) === "edit";
  const canSet = (item: Item) =>
    !fixedFolder(item) &&
    level(item) === "edit" &&
    (actor.role === "owner" || actor.role === "accountant" || item.createdById === actor.id);
  return { tx, actor, people, folders, level, canAdd, canSet, customerFolders };
}

export type LibraryContext = NonNullable<Awaited<ReturnType<typeof libraryContext>>>;

export function libraryReaders(ctx: Pick<LibraryContext, "folders" | "people">, item: Item) {
  const setting = effective(ctx.folders, item);
  return ctx.people.filter(
    (p) => resolveAccess(setting, { ...p, active: true, payslipOnly: false }) !== "none",
  );
}

export async function read<T>(
  db: Db,
  user: LibraryIdentity,
  fn: (ctx: LibraryContext) => Promise<T> | T,
  today = todayInJapan(),
) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(7301241::bigint)::text`;
    const ctx = await libraryContext(tx, user, today);
    return ctx ? fn(ctx) : null;
  });
}

export async function visible(ctx: LibraryContext, id: string) {
  const item =
    ctx.folders.get(id) ??
    (await ctx.tx.libraryItem.findFirst({
      where: { id, deletedAt: null },
      include: libraryInclude,
    }));
  return item && ctx.level(item) !== "none" ? item : null;
}

export type LibraryRow = {
  id: string;
  kind: LibraryKind;
  name: string;
  note: string | null;
  url: string | null;
  mime: string | null;
  byteSize: number | null;
  updatedAt: Date;
  updatedBy: string;
  access: { inherited: boolean; read: ReadScope; people: number };
  canEdit: boolean;
  /** A copy goes into the same folder. */
  canCopy: boolean;
  canSetAccess: boolean;
  revision: number;
  path: { id: string; name: string }[];
  excerpt?: string;
};

export function row(
  ctx: LibraryContext,
  item: Item,
  version?: { mime: string | null; byteSize: number | null },
): LibraryRow {
  const setting = effective(ctx.folders, item);
  const path = ancestors(ctx.folders, item.parentId)
    .reverse()
    .filter((f) => ctx.level(f) !== "none")
    .map(({ id, name }) => ({ id, name }));
  return {
    id: item.id,
    kind: item.kind as LibraryKind,
    name: item.name,
    note: item.note,
    url: item.url,
    mime: version?.mime ?? null,
    byteSize: version?.byteSize ?? null,
    updatedAt: item.updatedAt,
    updatedBy: userDisplayName(item.updater),
    access: {
      inherited: !item.readScope,
      read: setting.read,
      people: ctx.people.filter(
        (p) => resolveAccess(setting, { ...p, active: true, payslipOnly: false }) !== "none",
      ).length,
    },
    canEdit: !fixedFolder(item) && ctx.level(item) === "edit",
    canCopy: !fixedFolder(item) && item.kind !== "folder" && ctx.canAdd(item.parentId),
    canSetAccess: ctx.canSet(item),
    revision: item.revision,
    path,
  };
}

function scopeSql(actor: LibraryUser, trash: boolean, customerFolders?: Set<string>) {
  if (actor.apiActor) {
    const inside = customerFolders?.size
      ? Prisma.sql`(i.customer_root OR i.parent_id IN (${Prisma.join([...customerFolders])}))`
      : Prisma.sql`FALSE`;
    return Prisma.sql`(i.read_scope='all' OR (i.read_scope='customers' AND ${inside}))`;
  }
  if (actor.role === "owner") return Prisma.sql`TRUE`;
  const office = actor.role === "accountant";
  const read = trash
    ? Prisma.sql`coalesce(i.read_scope,i.trash_setting->>'read')`
    : Prisma.sql`i.read_scope`;
  const member = Prisma.sql`EXISTS (SELECT 1 FROM library_member m WHERE m.item_id=i.id AND m.user_id=${actor.id})`;
  const visible = Prisma.sql`((${read}='all' AND ${actor.role !== "viewer"}) OR (${read}='office' AND ${office}) OR (${read}='customers' AND ${actor.customers}) OR (${read}='people' AND (${member} OR i.trash_setting->'members' @> ${JSON.stringify([{ userId: actor.id }])}::jsonb)))`;
  if (!trash) return visible;
  const edit = Prisma.sql`coalesce(i.edit_scope,i.trash_setting->>'edit')`;
  return Prisma.sql`${visible} AND (${edit}='readers' OR (${edit}='office' AND ${office}) OR (${edit}='people' AND (
 EXISTS (SELECT 1 FROM library_member m WHERE m.item_id=i.id AND m.user_id=${actor.id} AND m.can_edit)
 OR i.trash_setting->'members' @> ${JSON.stringify([{ userId: actor.id, canEdit: true }])}::jsonb)))`;
}

export function visibleSql(ctx: LibraryContext) {
  const { actor, folders, level } = ctx;
  if (!actor.apiActor && actor.role === "owner") return Prisma.sql`TRUE`;
  const parents = [...folders.values()].filter((f) => level(f) !== "none").map((f) => f.id);
  const inheritedParents = parents.length
    ? Prisma.sql`i.parent_id IN (${Prisma.join(parents)})`
    : Prisma.sql`FALSE`;
  return Prisma.sql`(
 (i.read_scope IS NULL AND (${inheritedParents} OR (i.parent_id IS NULL AND ${actor.role !== "viewer"})))
 OR ${scopeSql(actor, false, ctx.customerFolders)})`;
}

export function location(
  ctx: LibraryContext,
  folderId: string | null,
  search: boolean,
  within: boolean,
) {
  const folders = [...ctx.folders.values()];
  if (search) {
    if (!within || !folderId) return Prisma.sql`TRUE`;
    const ids = folders
      .filter((f) => ancestors(ctx.folders, f.id).some((a) => a.id === folderId))
      .map((f) => f.id);
    return Prisma.sql`i.parent_id IN (${Prisma.join(ids)})`;
  }
  if (folderId) return Prisma.sql`i.parent_id=${folderId}`;
  const hidden = folders.filter((f) => ctx.level(f) === "none").map((f) => f.id);
  return hidden.length
    ? Prisma.sql`(i.parent_id IS NULL OR i.parent_id IN (${Prisma.join(hidden)}))`
    : Prisma.sql`i.parent_id IS NULL`;
}

export function searchSql(q = "") {
  const query = q.trim();
  if (!query) return Prisma.sql`TRUE`;
  const pattern = "%" + query.normalize("NFKC").replace(/[\\%_]/gu, (c) => "\\" + c) + "%";
  return Prisma.sql`(lower(normalize(i.search_text,NFKC)) LIKE lower(normalize(${pattern},NFKC))
    OR i.id IN (SELECT item_id FROM library_body WHERE lower(normalize(text,NFKC)) LIKE lower(normalize(${pattern},NFKC))))`;
}

export async function versions(tx: Tx, items: LibraryItem[]) {
  const versions = await tx.libraryVersion.findMany({
    where: { id: { in: items.flatMap((i) => (i.currentVersionId ? [i.currentVersionId] : [])) } },
    select: { id: true, itemId: true, mime: true, byteSize: true },
  });
  return new Map(versions.map((v) => [v.itemId, v]));
}

export async function listLibrary(
  db: Db,
  user: LibraryIdentity,
  {
    folderId,
    sort,
    q,
    within,
    page,
  }: {
    folderId: string | null;
    sort: "name" | "updated";
    q?: string;
    within?: boolean;
    page: number;
  },
) {
  return read(db, user, async (ctx) => {
    const folder = folderId ? ctx.folders.get(folderId) : null;
    if (folderId && (!folder || ctx.level(folder) === "none")) return null;
    const query = q?.trim();
    const where = Prisma.sql`FROM library_item i WHERE i.deleted_at IS NULL AND ${visibleSql(ctx)} AND ${location(ctx, folderId, !!query, !!within)} AND ${searchSql(query)}`;
    const order =
      sort === "updated"
        ? Prisma.sql`i.updated_at DESC`
        : Prisma.sql`lower(normalize(i.name,NFKC))`;
    const [count] = await ctx.tx.$queryRaw<
      { total: number }[]
    >`SELECT count(*)::int AS total ${where}`;
    const total = count?.total ?? 0;
    const offset = Math.min(total, Math.max(0, page - 1) * LIBRARY_PAGE_SIZE);
    const ids = await ctx.tx.$queryRaw<
      { id: string }[]
    >`SELECT i.id ${where} ORDER BY (i.kind='folder') DESC,${order},i.id LIMIT ${LIBRARY_PAGE_SIZE} OFFSET ${offset}`;
    const items = await ctx.tx.libraryItem.findMany({
      where: { id: { in: ids.map((i) => i.id) } },
      include: libraryInclude,
    });
    const files = await versions(ctx.tx, items);
    const excerpts = new Map<string, string>();
    if (query && ids.length) {
      const hits = await ctx.tx.$queryRaw<{ itemId: string; excerpt: string }[]>`
        SELECT item_id AS "itemId", substring(content FROM greatest(1,pos-40)
          FOR length(term)+40+least(40,pos-1)) AS excerpt
        FROM (
          SELECT item_id, normalize(text,NFKC) AS content, normalize(${query},NFKC) AS term,
            strpos(lower(normalize(text,NFKC)), lower(normalize(${query},NFKC))) AS pos
          FROM library_body WHERE item_id IN (${Prisma.join(ids.map((i) => i.id))})
        ) hits WHERE pos > 0`;
      for (const hit of hits) excerpts.set(hit.itemId, hit.excerpt);
    }
    const byId = new Map(items.map((item) => [item.id, row(ctx, item, files.get(item.id))]));
    return {
      folder: folder ? row(ctx, folder) : null,
      rows: ids.map(({ id }) => {
        const result = byId.get(id)!;
        const excerpt = excerpts.get(id);
        return excerpt ? { ...result, excerpt } : result;
      }),
      total,
      canAdd: ctx.canAdd(folderId),
    };
  });
}

function view(mime: string | null) {
  return LIBRARY_FORMATS.find((f) => f.mime === mime)?.view ?? null;
}

export async function getLibraryItem(db: Db, user: LibraryIdentity, id: string) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, id);
    if (!item) return null;
    const body = await ctx.tx.libraryBody.findUnique({
      where: { itemId: id },
      select: { seq: true, versionSeq: true },
    });
    const history = await ctx.tx.libraryVersion.findMany({
      where: { itemId: id },
      orderBy: { no: "desc" },
      select: {
        id: true,
        no: true,
        mime: true,
        originalName: true,
        byteSize: true,
        createdAt: true,
        creator: { select: { name: true, email: true } },
        restoredFrom: { select: { no: true } },
      },
    });
    return {
      ...row(
        ctx,
        item,
        history.find((v) => v.id === item.currentVersionId),
      ),
      versions: history.map((v) => ({
        id: v.id,
        no: v.no,
        current: v.id === item.currentVersionId && (!body || body.seq === body.versionSeq),
        mime: v.mime,
        byteSize: v.byteSize,
        view: view(v.mime),
        editor: libraryEditor(v.originalName ?? ""),
        createdAt: v.createdAt,
        createdBy: userDisplayName(v.creator),
        restoredFromNo: v.restoredFrom?.no ?? null,
      })),
    };
  });
}

export type LibraryDetail = NonNullable<Awaited<ReturnType<typeof getLibraryItem>>>;

export async function libraryFile(
  db: Db,
  user: LibraryIdentity,
  itemId: string,
  versionId?: string,
) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, itemId);
    if (item?.kind !== "file" || !item.currentVersionId) return null;
    const file = await ctx.tx.libraryVersion.findFirst({
      where: { itemId, id: versionId ?? item.currentVersionId },
    });
    if (!file?.storageKey || !file.mime || !file.originalName) return null;
    return {
      versionId: file.id,
      byteSize: file.byteSize,
      canEdit: file.id === item.currentVersionId && ctx.level(item) === "edit",
      storageKey: file.storageKey,
      mime: file.mime,
      name: file.originalName,
      inline: view(file.mime) !== null,
    };
  });
}

export async function libraryImage(db: Db, user: LibraryIdentity, itemId: string, imageId: string) {
  return read(db, user, async (ctx) => {
    const item = await visible(ctx, itemId);
    if (item?.kind !== "doc") return null;
    return ctx.tx.libraryImage.findFirst({
      where: { itemId, id: imageId },
      select: { storageKey: true, mime: true },
    });
  });
}

export async function libraryFolders(db: Db, user: LibraryIdentity) {
  return (
    (await read(db, user, (ctx) =>
      [...ctx.folders.values()]
        .filter((f) => ctx.level(f) === "edit")
        .map((f) => {
          const path = ancestors(ctx.folders, f.parentId).filter((a) => ctx.level(a) === "edit");
          return { id: f.id, name: f.name, depth: path.length + 1, parentId: path[0]?.id ?? null };
        }),
    )) ?? []
  );
}

export async function libraryAccessOf(db: Db, user: LibraryIdentity, ids: string[]) {
  return read(db, user, async (ctx) => {
    const items = await ctx.tx.libraryItem.findMany({
      where: { id: { in: ids }, deletedAt: null },
      include: libraryInclude,
    });
    if (!items.length || items.length !== ids.length || !items.every(ctx.canSet)) return null;
    const first = items[0]!;
    const parent = inherited(ctx.folders, first.parentId);
    const setting = items.length === 1 ? own(first) : null;
    return {
      own: setting && setting.read !== "customers" ? { ...setting, read: setting.read } : null,
      inherited: {
        folder: parent.folder && ctx.level(parent.folder) !== "none" ? parent.folder.name : null,
        setting: parent.setting,
      },
      // An owner always edits everything, so there is nothing to choose.
      people: ctx.people.filter(({ role }) => role !== "owner"),
      me: ctx.actor.id,
    };
  });
}

export async function listLibraryTrash(db: Db, user: LibraryIdentity, page: number) {
  return (
    (await read(db, user, async (ctx) => {
      const where = Prisma.sql`FROM library_item i WHERE i.deleted_at IS NOT NULL AND i.purged_at IS NULL AND ${scopeSql(ctx.actor, true)}`;
      const [count] = await ctx.tx.$queryRaw<
        { total: number }[]
      >`SELECT count(*)::int AS total ${where}`;
      const total = count?.total ?? 0;
      const offset = Math.min(total, Math.max(0, page - 1) * LIBRARY_PAGE_SIZE);
      const roots = await ctx.tx.$queryRaw<
        { id: string }[]
      >`SELECT i.id ${where} ORDER BY i.deleted_at DESC,i.trash_root_id,i.id LIMIT ${LIBRARY_PAGE_SIZE} OFFSET ${offset}`;
      const ids = roots.map((i) => i.id);
      const selected = await ctx.tx.libraryItem.findMany({
        where: { id: { in: ids } },
        include: libraryInclude,
        orderBy: [{ deletedAt: "desc" }, { id: "asc" }],
      });
      const folders = selected.filter((item) => item.kind === "folder").map((item) => item.id);
      const inside = folders.length
        ? await ctx.tx.$queryRaw<
            { id: string; count: number }[]
          >`WITH RECURSIVE tree(ancestor,id,trash_root_id) AS (
              SELECT id,id,trash_root_id FROM library_item WHERE id IN (${Prisma.join(folders)})
              UNION ALL
              SELECT tree.ancestor,i.id,i.trash_root_id FROM library_item i
              JOIN tree ON i.parent_id=tree.id AND i.trash_root_id=tree.trash_root_id
              WHERE i.deleted_at IS NOT NULL AND i.purged_at IS NULL
            )
            SELECT tree.ancestor AS id,count(*)::int AS count FROM tree
            JOIN library_item i ON i.id=tree.id
            WHERE i.id<>tree.ancestor AND ${scopeSql(ctx.actor, true)}
            GROUP BY tree.ancestor`
        : [];
      const files = await versions(ctx.tx, selected);
      return {
        total,
        rows: selected.map((i) => ({
          id: i.id,
          kind: i.kind as LibraryKind,
          name: i.name,
          mime: files.get(i.id)?.mime ?? null,
          inside: inside.find((a) => a.id === i.id)?.count ?? 0,
          deletedAt: i.deletedAt!,
          deletedBy: userDisplayName(i.deleter!),
        })),
      };
    })) ?? { rows: [], total: 0 }
  );
}
