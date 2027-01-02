// Requires features: library
import type { Db } from "./audit";
import type { CustomerChange, CustomerErase } from "./features/types";
import { newId } from "./ids";
import { libraryNameProblem } from "./library-rules";
import { purgeItems } from "./library-write";
import { audit, update, type LibraryMutation } from "./library-write-common";
import { lockSettings, type Tx } from "./transaction";

function folderName(value: string, fallback: string) {
  if (!libraryNameProblem(value)) return value.trim();
  const clean = value.replace(/[\p{Cc}\p{Cs}]/gu, " ").trim();
  return [...clean].slice(0, 200).join("").trim() || fallback;
}

export type CustomerLibraryTarget = { customerId: string } | { dealId: string };

async function createFolder(
  ctx: LibraryMutation,
  parentId: string | null,
  name: string,
  target?: CustomerLibraryTarget,
) {
  const id = newId();
  await ctx.tx.libraryItem.create({
    data: {
      id,
      parentId,
      name,
      searchText: name,
      kind: "folder",
      createdById: ctx.actor.id,
      updatedById: ctx.actor.id,
      ...(target ?? { customerRoot: true, readScope: "customers", editScope: "readers" }),
    },
  });
  await audit(ctx, id, "create", { kind: "folder", parentId });
  return id;
}

// Both opening and synchronization run under the library lock. A merge can exceed
// the depth allowed for manual moves, so only the parent is checked here.
export async function ensureCustomerFolder(
  ctx: LibraryMutation,
  target: CustomerLibraryTarget,
): Promise<string> {
  const { tx } = ctx;
  const customer =
    "customerId" in target
      ? await tx.customer.findUniqueOrThrow({
          where: { id: target.customerId },
          select: { name: true, mergedIntoId: true },
        })
      : null;
  const deal =
    "dealId" in target
      ? await tx.deal.findUniqueOrThrow({
          where: { id: target.dealId },
          select: { title: true, customerId: true },
        })
      : null;
  const parentCustomer = deal?.customerId ?? customer?.mergedIntoId;
  const parentId = parentCustomer
    ? await ensureCustomerFolder(ctx, { customerId: parentCustomer })
    : ((await tx.libraryItem.findFirst({ where: { customerRoot: true }, select: { id: true } }))
        ?.id ?? (await createFolder(ctx, null, "顧客")));
  const name = deal ? folderName(deal.title, "案件") : folderName(customer!.name, "顧客");
  const folder = await tx.libraryItem.findUnique({
    where: target,
    select: { id: true, name: true, parentId: true },
  });
  if (!folder) return createFolder(ctx, parentId, name, target);
  if (folder.parentId !== parentId || folder.name !== name) {
    const moved = folder.parentId !== parentId;
    await update(
      ctx,
      folder,
      { parentId, name, searchText: name },
      moved ? "move" : "rename",
      moved ? { parentId } : {},
    );
    if (moved && folder.name !== name) await audit(ctx, folder.id, "rename");
  }
  return folder.id;
}

function targets({
  customerIds = [],
  dealIds = [],
}: Pick<CustomerChange, "customerIds" | "dealIds">) {
  return { OR: [{ customerId: { in: customerIds } }, { dealId: { in: dealIds } }] };
}

export async function placeCustomerFolders(tx: Tx, change: CustomerChange) {
  await lockSettings(tx, "library");
  const folders = await tx.libraryItem.findMany({
    where: targets(change),
    select: { customerId: true, dealId: true },
  });
  const ctx = { tx, actor: { id: change.userId } };
  for (const folder of folders) {
    if (folder.customerId) await ensureCustomerFolder(ctx, { customerId: folder.customerId });
    if (folder.dealId) await ensureCustomerFolder(ctx, { dealId: folder.dealId });
  }
}

async function contents(db: Db, { customerIds, dealIds }: CustomerErase) {
  return db.$queryRaw<
    {
      id: string;
      kind: string;
      deletedAt: Date | null;
      deletedById: string | null;
      trashRootId: string | null;
    }[]
  >`
    WITH RECURSIVE contents AS (
      SELECT id FROM library_item WHERE customer_id = ANY(${customerIds}::text[])
        OR deal_id = ANY(${dealIds}::text[])
      UNION
      SELECT i.id FROM library_item i JOIN contents c ON i.parent_id = c.id WHERE i.purged_at IS NULL
    )
    SELECT i.id, i.kind, i.deleted_at AS "deletedAt", i.deleted_by_id AS "deletedById",
      i.trash_root_id AS "trashRootId"
    FROM library_item i JOIN contents c ON i.id = c.id`;
}

export async function customerEraseCounts(db: Db, input: CustomerErase) {
  const items = await contents(db, input);
  const links = await db.libraryLink.count({
    where: { ...targets(input), itemId: { notIn: items.map((i) => i.id) } },
  });
  return { files: items.filter((i) => i.kind !== "folder").length, links };
}

export async function eraseCustomerLibrary(tx: Tx, input: CustomerErase) {
  await lockSettings(tx, "library");
  const items = await contents(tx, input);
  if (items.length) await purgeItems({ tx, actor: { id: input.userId } }, items);
  await tx.libraryLink.deleteMany({ where: targets(input) });
}
