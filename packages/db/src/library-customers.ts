// Requires features: customers
import type { Db } from "./audit";
import { customerFamily, mergedCustomerId } from "./customer-family";
import { newId } from "./ids";
import {
  fixedFolder,
  libraryInclude,
  read,
  row,
  searchSql,
  versions,
  visible,
  visibleSql,
  type LibraryContext,
  type LibraryIdentity,
  type LibraryRow,
} from "./library";
import {
  ensureCustomerFolder,
  type CustomerLibraryTarget as Target,
} from "./library-customer-folders";
import { audit, missing, write, type LibraryActor } from "./library-write-common";
import { runInTransaction, type Tx } from "./transaction";

type CustomerRow = LibraryRow & { deal: string | null; linkId: string | null };

export async function currentTarget(tx: Tx, target: Target): Promise<Target | null> {
  if ("dealId" in target) {
    const deal = await tx.deal.findFirst({
      where: { id: target.dealId, deletedAt: null, customer: { deletedAt: null, erasedAt: null } },
      select: { id: true },
    });
    return deal ? { dealId: deal.id } : null;
  }
  const id = (await mergedCustomerId(tx, target.customerId)) ?? target.customerId;
  const customer = await tx.customer.findFirst({
    where: { id, deletedAt: null, erasedAt: null, mergedIntoId: null },
    select: { id: true },
  });
  return customer ? { customerId: customer.id } : null;
}

export async function writeTarget<T>(
  db: Db,
  actor: LibraryActor,
  target: Target,
  fn: (ctx: LibraryContext, current: Target) => Promise<T>,
) {
  return runInTransaction(db, async (tx) => {
    // Customer changes lock their records before entering the library hook.
    // Take the FK locks in the same order and recheck the target inside the library lock.
    if ("dealId" in target) {
      await tx.$queryRaw`SELECT id FROM customer WHERE id = (SELECT customer_id FROM deal WHERE id = ${target.dealId}) FOR KEY SHARE`;
      await tx.$queryRaw`SELECT id FROM deal WHERE id = ${target.dealId} FOR KEY SHARE`;
    } else {
      const current = await currentTarget(tx, target);
      if (!current || !("customerId" in current)) missing();
      await tx.$queryRaw`SELECT id FROM customer WHERE id = ${current.customerId} FOR KEY SHARE`;
    }
    return write(tx, actor, async (ctx) => {
      if (!ctx.actor.customers) missing();
      const current = await currentTarget(tx, target);
      if (!current) missing();
      return fn(ctx, current);
    });
  });
}

export function openCustomerFolder(db: Db, actor: LibraryActor, target: Target) {
  return writeTarget(db, actor, target, async (ctx, current) => ({
    id: await ensureCustomerFolder(ctx, current),
  }));
}

export function linkLibraryItem(
  db: Db,
  actor: LibraryActor,
  { itemId, target }: { itemId: string; target: Target },
) {
  return writeTarget(db, actor, target, async (ctx, current) => {
    const item = await visible(ctx, itemId);
    if (!item || fixedFolder(item)) missing();
    const id = newId();
    const { count } = await ctx.tx.libraryLink.createMany({
      data: [{ id, itemId, ...current, createdById: ctx.actor.id }],
      skipDuplicates: true,
    });
    if (count) await audit(ctx, itemId, "linked", { linkId: id, ...current });
  });
}

export function unlinkLibraryItem(db: Db, actor: LibraryActor, { linkId }: { linkId: string }) {
  return write(db, actor, async (ctx) => {
    const link = await ctx.tx.libraryLink.findUnique({ where: { id: linkId } });
    if (!ctx.actor.customers || !link || !(await visible(ctx, link.itemId))) missing();
    await ctx.tx.libraryLink.delete({ where: { id: linkId } });
    await audit(ctx, link.itemId, "unlinked", {
      linkId,
      customerId: link.customerId,
      dealId: link.dealId,
    });
  });
}

export function customerLibrary(
  db: Db,
  user: LibraryIdentity,
  target: Target,
  limit = 100,
  offset = 0,
) {
  return read(db, user, async (ctx) => {
    if (!ctx.actor.customers) return null;
    const current = await currentTarget(ctx.tx, target);
    if (!current) return null;
    const customerIds = new Set(
      "customerId" in current ? await customerFamily(ctx.tx, current.customerId) : [],
    );
    const deals = await ctx.tx.deal.findMany({
      where:
        "dealId" in current ? { id: current.dealId } : { customerId: { in: [...customerIds] } },
      select: { id: true, title: true },
    });
    const titles = new Map(deals.map((d) => [d.id, d.title]));
    const parents = new Map<string, string | null>();
    let folderId: string | null = null;
    for (const folder of ctx.folders.values()) {
      if (folder.customerId && customerIds.has(folder.customerId)) parents.set(folder.id, null);
      if (folder.dealId && titles.has(folder.dealId))
        parents.set(folder.id, titles.get(folder.dealId)!);
      if (
        ("dealId" in current
          ? folder.dealId === current.dealId
          : folder.customerId === current.customerId) &&
        ctx.level(folder) !== "none"
      )
        folderId = folder.id;
    }
    const links = {
      OR: [{ customerId: { in: [...customerIds] } }, { dealId: { in: [...titles.keys()] } }],
    };
    const items = await ctx.tx.libraryItem.findMany({
      where: {
        deletedAt: null,
        OR: [{ parentId: { in: [...parents.keys()] } }, { links: { some: links } }],
      },
      include: {
        ...libraryInclude,
        links: {
          where: links,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, dealId: true },
        },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    });
    const allowed = items.filter((item) => !fixedFolder(item) && ctx.level(item) !== "none");
    const selected = allowed.slice(offset, offset + limit);
    const files = await versions(ctx.tx, selected);
    const rows: CustomerRow[] = selected.map((item) => {
      const link = item.links[0];
      const deal =
        parents.get(item.parentId ?? "") ?? (link?.dealId ? titles.get(link.dealId) : null);
      return {
        ...row(ctx, item, files.get(item.id)),
        deal: deal ?? null,
        linkId: link?.id ?? null,
      };
    });
    return {
      folderId,
      canAdd: folderId ? ctx.canAdd(folderId) : true,
      rows,
      total: allowed.length,
      nextOffset: offset + rows.length < allowed.length ? offset + rows.length : null,
    };
  });
}

/** What can be attached: everything but folders, the newest first. */
export function libraryChoices(db: Db, user: LibraryIdentity, q: string) {
  return read(db, user, async (ctx) => {
    if (!ctx.actor.customers) return null;
    const ids = await ctx.tx.$queryRaw<{ id: string }[]>`
      SELECT i.id FROM library_item i
      WHERE i.deleted_at IS NULL AND i.kind<>'folder' AND ${visibleSql(ctx)} AND ${searchSql(q)}
      ORDER BY i.updated_at DESC,i.id LIMIT 20`;
    const items = await ctx.tx.libraryItem.findMany({
      where: { id: { in: ids.map((i) => i.id) } },
      include: libraryInclude,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    });
    const files = await versions(ctx.tx, items);
    return items.map((item) => row(ctx, item, files.get(item.id)));
  });
}
