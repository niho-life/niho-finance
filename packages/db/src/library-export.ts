import type { Db } from "./audit";
import {
  read,
  visible,
  visibleSql,
  location,
  searchSql,
  ancestors,
  type LibraryIdentity,
} from "./library";
import { docImages, type LibraryDoc, type LibrarySheet } from "./library-body";
import { LIBRARY_ZIP_MAX_BYTES, LIBRARY_ZIP_MAX_ITEMS, type LibraryKind } from "./library-rules";
import {
  audit,
  write,
  create,
  missing,
  consume,
  type LibraryFileInput,
} from "./library-write-common";
import { currentTarget, writeTarget } from "./library-customers";
import { ensureCustomerFolder } from "./library-customer-folders";
import { addLibraryFile, replaceLibraryFile } from "./library-write";
import { Prisma } from "./prisma";

export function libraryExportItem(db: Db, user: LibraryIdentity, id: string, versionId?: string) {
  return read(db, user, async (ctx) => {
    const { tx } = ctx;
    const item = await visible(ctx, id);
    if (!item) return null;
    const base = { id, name: item.name };
    const { kind } = item;
    if (kind === "link" || kind === "folder")
      return versionId !== undefined ? null : ({ ...base, kind, url: item.url } as const);
    const version = versionId ?? (kind === "file" ? item.currentVersionId : null);
    const record =
      version !== null
        ? await tx.libraryVersion.findFirst({ where: { id: version, itemId: id } })
        : await tx.libraryBody.findUnique({ where: { itemId: id } });
    if (!record) return null;
    if (kind === "file" && "storageKey" in record && record.storageKey && record.mime)
      return {
        ...base,
        kind,
        storageKey: record.storageKey,
        mime: record.mime,
        byteSize: record.byteSize,
        versionId: record.id,
      } as const;
    if (!record.body) return null;
    if (kind === "sheet") return { ...base, kind, body: record.body as LibrarySheet } as const;
    if (kind !== "doc") return null;
    const body = record.body as LibraryDoc;
    const images = await tx.libraryImage.findMany({
      where: { itemId: id, id: { in: docImages(body) } },
      select: { id: true, storageKey: true, mime: true, byteSize: true },
    });
    return { ...base, kind, body, images } as const;
  });
}
export type LibraryExportItem = NonNullable<Awaited<ReturnType<typeof libraryExportItem>>>;

export function libraryExportName(name: string, used: ReadonlySet<string> = new Set()) {
  let safe =
    name
      .normalize("NFC")
      .replace(/[<>:"/\\|?*\p{Cc}\p{Cs}]/gu, "_")
      .replace(/[. ]+$/u, "") || "_";
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$|clock\$) *(?:\.|$)/i.test(safe))
    safe = "_" + safe;
  const dot = safe.lastIndexOf(".");
  const ext = dot > 0 && Buffer.byteLength(safe.slice(dot)) <= 64 ? safe.slice(dot) : "";
  const stem = safe.slice(0, safe.length - ext.length);
  for (let n = 1; ; n++) {
    const suffix = (n === 1 ? "" : "（" + n + "）") + ext;
    let prefix = "",
      length = Buffer.byteLength(suffix);
    for (const char of stem) {
      length += Buffer.byteLength(char);
      if (length > 255) break;
      prefix += char;
    }
    const result = (prefix === stem ? prefix : prefix.replace(/[. ]+$/u, "")) + suffix;
    const key = result.toLowerCase();
    if (!used.has(key)) return result;
  }
}

type Target = {
  folderId?: string | undefined;
  customerId?: string | undefined;
  dealId?: string | undefined;
};

export function libraryApiList(
  db: Db,
  user: LibraryIdentity,
  input: Target & { q?: string | undefined; after?: string | undefined; limit: number },
) {
  return read(db, user, async (ctx) => {
    const { tx, folders } = ctx;
    const { folderId, customerId, dealId, q, after, limit } = input;
    let place = location(ctx, folderId ?? null, !!q?.trim(), true);
    if (folderId && (!folders.has(folderId) || ctx.level(folders.get(folderId)!) === "none"))
      return null;
    if (customerId || dealId) {
      if (!ctx.actor.customers) return null;
      const target = await currentTarget(tx, dealId ? { dealId } : { customerId: customerId! });
      if (!target) return null;
      const folder = [...folders.values()].find((f) =>
        "dealId" in target ? f.dealId === target.dealId : f.customerId === target.customerId,
      );
      if (folder && ctx.level(folder) === "none") return null;
      const parents = folder
        ? [...folders.values()]
            .filter((f) => ancestors(folders, f.id).includes(folder))
            .map((f) => f.id)
        : [];
      const links =
        "dealId" in target
          ? Prisma.sql`l.deal_id=${target.dealId}`
          : Prisma.sql`l.customer_id=${target.customerId}`;
      const inside = parents.length
        ? Prisma.sql`i.parent_id IN (${Prisma.join(parents)})`
        : Prisma.sql`FALSE`;
      place = Prisma.sql`(${inside} OR EXISTS (SELECT 1 FROM library_link l WHERE l.item_id=i.id AND ${links}))`;
    }
    const where = Prisma.sql`FROM library_item i WHERE i.deleted_at IS NULL AND ${visibleSql(ctx)} AND ${place} AND ${searchSql(q)}`;
    if (
      after &&
      !(await tx.$queryRaw<{ id: string }[]>`SELECT i.id ${where} AND i.id=${after}`).length
    )
      return null;
    return tx.$queryRaw<
      { id: string; name: string; kind: LibraryKind; updatedAt: Date }[]
    >`SELECT i.id,i.name,i.kind,i.updated_at AS "updatedAt" ${where} AND i.id > ${after ?? ""} ORDER BY i.id LIMIT ${limit + 1}`;
  });
}

export async function libraryApiWrite(
  db: Db,
  user: LibraryIdentity,
  input: Target & { name: string; id?: string },
  file?: LibraryFileInput,
) {
  const { id, folderId, customerId, dealId, name } = input;
  if (id && file)
    return write(db, user, async (ctx) => {
      const item = await visible(ctx, id);
      if (item?.kind !== "file" || ctx.level(item) !== "edit") missing();
      return replaceLibraryFile(ctx.tx, user, id, file, item.revision);
    });
  if (customerId || dealId)
    return writeTarget(
      db,
      user,
      dealId ? { dealId } : { customerId: customerId! },
      async (ctx, target) => {
        const parentId = await ensureCustomerFolder(ctx, target);
        return file
          ? addLibraryFile(ctx.tx, user, { parentId, file })
          : write(ctx.tx, user, (ctx) => create(ctx, "folder", { parentId, name }));
      },
    );
  return write(db, user, async (ctx) => {
    const parentId = folderId ?? null;
    if (!ctx.canAdd(parentId)) missing();
    if (file) await consume(ctx, file);
    return file
      ? create(ctx, "file", { parentId, name }, file)
      : create(ctx, "folder", { parentId, name });
  });
}

type Entry = {
  id: string;
  name: string;
  kind: LibraryKind;
  parentId: string | null;
  bytes: number;
};
export function libraryExportTree(db: Db, user: LibraryIdentity, ids: string[]) {
  return read(db, user, async (ctx) => {
    const { tx } = ctx;
    const selected = new Set(ids);
    const items = await tx.$queryRaw<Entry[]>`SELECT i.id,i.name,i.kind,i.parent_id AS "parentId",
 coalesce(v.byte_size,octet_length(i.url),0)::int AS bytes
 FROM library_item i LEFT JOIN library_version v ON v.id=i.current_version_id AND v.item_id=i.id
 WHERE i.deleted_at IS NULL AND ${visibleSql(ctx)} ORDER BY i.name,i.id`;
    const byId = new Map(items.map((i) => [i.id, i]));
    const children = new Map<string, Entry[]>();
    for (const item of items) {
      if (!item.parentId) continue;
      const group = children.get(item.parentId) ?? [];
      group.push(item);
      children.set(item.parentId, group);
    }
    const roots = items.filter((i) => {
      if (!selected.has(i.id)) return false;
      let parent = i.parentId;
      while (parent && byId.has(parent)) {
        if (selected.has(parent)) return false;
        parent = byId.get(parent)!.parentId;
      }
      return true;
    });
    if (!roots.length) return null;
    const entries: { path: string; item: Entry }[] = [];
    const folders: { id: string; name: string; start: number; end: number }[] = [];
    const visited = new Set<string>();
    function visit(group: Entry[], prefix: string, split: boolean) {
      const used = new Set<string>();
      if (!prefix) used.add("読み込めなかった物.txt");
      for (const item of group) {
        if (visited.has(item.id)) continue;
        visited.add(item.id);
        const extension =
          item.kind === "doc"
            ? ".docx"
            : item.kind === "sheet"
              ? ".xlsx"
              : item.kind === "link"
                ? ".url"
                : "";
        const name = libraryExportName(item.name + extension, used);
        used.add(name.toLowerCase());
        const path = prefix + name;
        entries.push({ path, item });
        if (item.kind === "folder") {
          const start = entries.length;
          visit(children.get(item.id) ?? [], path + "/", !prefix && roots.length === 1);
          if (split) folders.push({ id: item.id, name: item.name, start, end: entries.length });
        }
      }
    }
    visit(roots, "", roots.length > 1);
    const bodies = entries.filter(({ item }) => item.kind === "doc" || item.kind === "sheet");
    if (bodies.length) {
      const sizes = await tx.$queryRaw<
        { id: string; bytes: number }[]
      >`SELECT b.item_id AS id,(octet_length(b.body::text)+coalesce((SELECT sum(m.byte_size) FROM library_image m
 WHERE m.item_id=b.item_id AND strpos(b.body::text,m.id)>0),0))::int AS bytes
 FROM library_body b WHERE b.item_id IN (${Prisma.join(bodies.map((e) => e.item.id))})`;
      for (const { id, bytes } of sizes) byId.get(id)!.bytes = bytes;
    }
    const amount = (list: typeof entries) => ({
      count: list.filter(({ item }) => item.kind !== "folder").length,
      bytes: list.reduce((total, e) => total + e.item.bytes, 0),
    });
    const { count, bytes } = amount(entries);
    const sizes = folders.map(({ id, name, start, end }) => ({
      id,
      name,
      ...amount(entries.slice(start, end)),
    }));
    return {
      entries,
      name: roots.length === 1 ? roots[0]!.name : "資料",
      count,
      bytes,
      folders: sizes,
      tooLarge: count > LIBRARY_ZIP_MAX_ITEMS || bytes > LIBRARY_ZIP_MAX_BYTES,
      ids: roots.map((i) => i.id),
    };
  });
}

export function recordLibraryExport(
  db: Db,
  user: LibraryIdentity,
  ids: string[],
  format: string,
  count: number,
) {
  return read(db, user, (ctx) => audit(ctx, ids[0]!, "export", { ids, format, count }));
}
