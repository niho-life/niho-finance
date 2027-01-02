// Requires features: customers library
import { describe, expect, it } from "vitest";
import {
  addLibraryFile,
  createCustomer,
  createDeal,
  createLibraryLink,
  createLibraryFolder,
  customerLibrary,
  eraseCustomer,
  getLibraryItem,
  libraryChoices,
  libraryConfirmationAudience,
  listMyLibraryConfirmations,
  requestLibraryConfirmation,
  linkLibraryItem,
  listLibrary,
  listLibraryTrash,
  mergeCustomers,
  moveLibraryItems,
  newId,
  openCustomerFolder,
  previewCustomerErase,
  purgeLibraryItems,
  renameLibraryItem,
  replaceLibraryFile,
  restoreLibraryItems,
  setCompanyFeature,
  setLibraryAccess,
  trashLibraryItems,
  undoCustomerMerge,
  unlinkLibraryItem,
  updateCustomer,
  updateDeal,
  type Db,
  type UserRole,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const options = { actor: "owner@example.com" };
const revision = (row: { id: string; revision: number }) => ({
  id: row.id,
  expectedRevision: row.revision,
});
const rollback = new Error("rollback library customers");
const file = () => ({
  storageKey: "library/2027/01/" + newId(),
  originalName: "架空資料.pdf",
  sha256: "a".repeat(64),
  mime: "application/pdf",
  byteSize: 100,
});

async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: options.actor } });
  await setCompanyFeature(db, "customers", true, options);
  await setCompanyFeature(db, "library", true, options);
  const customer = await createCustomer(db, { kind: "company", name: "架空商店" }, options);
  const deal = await createDeal(db, customer.id, { title: "架空案件" }, options);
  return {
    db,
    owner,
    customer,
    deal,
    target: { customerId: customer.id },
    project: { dealId: deal.id },
  };
}

async function fixture(test: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await test(await setup(tx));
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("顧客・案件の資料", () => {
  it("顧客フォルダ内の通常の資料を個別に戻しても根や自動フォルダと区別する", () =>
    fixture(async ({ db, owner, target }) => {
      const { id: customerFolder } = await openCustomerFolder(db, owner, target);
      const root = (await getLibraryItem(db, owner, customerFolder))!.path[0]!.id;
      const parent = await createLibraryFolder(db, owner, { parentId: customerFolder, name: "親" });
      const folder = await createLibraryFolder(db, owner, { parentId: parent.id, name: "子" });
      const item = await createLibraryLink(db, owner, {
        parentId: parent.id,
        name: "資料",
        url: "https://example.invalid",
      });
      await trashLibraryItems(db, owner, [parent.id]);
      await restoreLibraryItems(db, owner, [folder.id, item.id], {});
      for (const id of [folder.id, item.id]) {
        expect(await db.libraryItem.findUniqueOrThrow({ where: { id } })).toMatchObject({
          parentId: null,
          readScope: "customers",
          customerRoot: false,
        });
        expect(await getLibraryItem(db, owner, id)).toMatchObject({ canEdit: true });
      }
      expect(await openCustomerFolder(db, owner, target)).toEqual({ id: customerFolder });
      expect(
        await db.libraryItem.findMany({ where: { customerRoot: true }, select: { id: true } }),
      ).toEqual([{ id: root }]);
    }));

  it("顧客資料の続きも閲覧権限を確認して返す", () =>
    fixture(async ({ db, owner, target }) => {
      const { id: parentId } = await openCustomerFolder(db, owner, target);
      for (let i = 0; i < 3; i++)
        await createLibraryLink(db, owner, {
          parentId,
          name: `資料 ${i}`,
          url: "https://example.invalid",
        });
      const first = (await customerLibrary(db, owner, target, 2))!;
      expect(first).toMatchObject({ total: 3, nextOffset: 2 });
      const last = (await customerLibrary(db, owner, target, 2, first.nextOffset!))!;
      expect(last).toMatchObject({ total: 3, nextOffset: null });
      expect(new Set([...first.rows, ...last.rows].map(({ id }) => id)).size).toBe(3);
    }));

  it("同時に開いても根・顧客・案件が一つずつでき、再度開くと同じ ID を返す", async () => {
    const db = testPrisma();
    const previous = await db.company.findFirstOrThrow();
    const { owner, customer, project } = await setup(db);
    try {
      const [a, b] = await Promise.all([
        openCustomerFolder(db, owner, project),
        openCustomerFolder(db, owner, project),
      ]);
      expect(b).toEqual(a);
      expect(await openCustomerFolder(db, owner, project)).toEqual(a);
      expect(
        await db.libraryItem.count({
          where: { OR: [{ readScope: "customers" }, { customerId: customer.id }, project] },
        }),
      ).toBe(3);
    } finally {
      await eraseCustomer(db, await previewCustomerErase(db, customer.id, options), options);
      await setCompanyFeature(db, "library", previous.libraryEnabled, options);
      await setCompanyFeature(db, "customers", previous.customersEnabled, options);
    }
  });

  it("顧客を扱う人だけが一覧・検索・詳細・確認の相手・ゴミ箱で見られ、機能を切ると管理者だけになる", () =>
    fixture(async ({ db, owner, target, project }) => {
      const create = (role: UserRole, customerAccess = false) =>
        db.user.create({
          data: {
            id: newId(),
            email: newId() + "@example.invalid",
            role,
            customerAccess,
            acceptedAt: new Date(),
          },
        });
      const staff = await create("employee", true);
      const hidden = [await create("accountant"), await create("employee"), await create("viewer")];
      const { id: parentId } = await openCustomerFolder(db, staff, project);
      const { id } = await addLibraryFile(db, staff, { parentId, file: file() });
      const search = { folderId: null, page: 1, sort: "updated" as const, q: "架空資料" };
      expect(await listLibrary(db, staff, search)).toMatchObject({ total: 1, rows: [{ id }] });
      expect(await customerLibrary(db, staff, target)).toMatchObject({
        total: 1,
        canAdd: true,
        rows: [{ id, deal: "架空案件" }],
      });
      const people = (await libraryConfirmationAudience(db, owner, id))!.people.map((p) => p.id);
      expect(people).toContain(staff.id);
      await requestLibraryConfirmation(db, owner, {
        itemId: id,
        revision: 0,
        audience: "readers",
        dueOn: null,
      });
      expect(await listMyLibraryConfirmations(db, staff)).toMatchObject([{ itemId: id }]);
      for (const user of hidden) {
        expect(people).not.toContain(user.id);
        expect(await listMyLibraryConfirmations(db, user)).toEqual([]);
        expect(await listLibrary(db, user, { ...search, q: "架空商店" })).toMatchObject({
          total: 0,
          rows: [],
        });
        expect(await listLibrary(db, user, search)).toMatchObject({ total: 0, rows: [] });
        expect(
          await listLibrary(db, user, { ...search, folderId: parentId, q: undefined }),
        ).toBeNull();
        expect(await getLibraryItem(db, user, id)).toBeNull();
        expect(await customerLibrary(db, user, target)).toBeNull();
        expect(await libraryChoices(db, user, "架空資料")).toBeNull();
        await expect(openCustomerFolder(db, user, project)).rejects.toThrow();
      }
      await setCompanyFeature(db, "customers", false, options);
      expect(await customerLibrary(db, owner, target)).toBeNull();
      expect(await getLibraryItem(db, owner, id)).toMatchObject({
        id,
        access: { read: "customers" },
      });
      expect(await getLibraryItem(db, staff, id)).toBeNull();
      expect(await listMyLibraryConfirmations(db, staff)).toEqual([]);
      await trashLibraryItems(db, owner, [id]);
      expect((await listLibraryTrash(db, staff, 1)).rows.some((r) => r.id === id)).toBe(false);
      expect((await listLibraryTrash(db, owner, 1)).rows.some((r) => r.id === id)).toBe(true);
    }));

  it("自動のフォルダを保護し、中の資料だけを移せる。名前・件名と統合・取り消しに追う", () =>
    fixture(async ({ db, owner, customer, deal, target, project }) => {
      const { id: parentId } = await openCustomerFolder(db, owner, project);
      const { id: customerId } = await openCustomerFolder(db, owner, target);
      const path = (await getLibraryItem(db, owner, parentId))!.path;
      const root = path[0]!.id;
      const { id } = await addLibraryFile(db, owner, { parentId, file: file() });
      for (const folder of [root, customerId, parentId]) {
        expect(await getLibraryItem(db, owner, folder)).toMatchObject({
          canEdit: false,
          canCopy: false,
          canSetAccess: false,
        });
        await expect(
          renameLibraryItem(db, owner, { id: folder, name: "架空変更", revision: 0 }),
        ).rejects.toThrow();
        await expect(
          moveLibraryItems(db, owner, { ids: [id, folder], parentId: null, confirmed: true }),
        ).rejects.toThrow();
        await expect(
          setLibraryAccess(db, owner, { ids: [folder], access: null }),
        ).rejects.toThrow();
        await expect(trashLibraryItems(db, owner, [id, folder])).rejects.toThrow();
      }
      await expect(linkLibraryItem(db, owner, { itemId: parentId, target })).rejects.toThrow();
      await expect(
        setLibraryAccess(db, owner, {
          ids: [id],
          access: { read: "customers" as "people", edit: "readers", members: [] },
        }),
      ).rejects.toThrow();
      await moveLibraryItems(db, owner, { ids: [id], parentId: customerId });
      expect(await customerLibrary(db, owner, project)).toMatchObject({ total: 0 });
      const changed = await updateCustomer(
        db,
        { ...revision(customer), kind: "company", name: "架空改名" },
        options,
      );
      await updateDeal(db, { ...revision(deal), title: "架空新件名" }, options);
      expect(await getLibraryItem(db, owner, customerId)).toMatchObject({ name: "架空改名" });
      expect(await getLibraryItem(db, owner, parentId)).toMatchObject({ name: "架空新件名" });
      const other = await createCustomer(db, { kind: "company", name: "架空別店" }, options);
      await db.customer.update({
        where: { id: other.id },
        data: { createdAt: new Date(customer.createdAt.getTime() - 1000) },
      });
      const otherFolder = await openCustomerFolder(db, owner, { customerId: other.id });
      const merge = await mergeCustomers(
        db,
        { a: revision(changed), b: revision(other), choices: { name: "a" } },
        options,
      );
      const into = await openCustomerFolder(db, owner, { customerId: merge.intoId });
      expect(await openCustomerFolder(db, owner, target)).toEqual(into);
      expect(await getLibraryItem(db, owner, customerId)).toMatchObject({
        path: [{ id: root }, { id: otherFolder.id }],
      });
      expect(await getLibraryItem(db, owner, parentId)).toMatchObject({
        path: [{ id: root }, { id: otherFolder.id }],
      });
      await undoCustomerMerge(db, merge.id, options);
      expect(await getLibraryItem(db, owner, customerId)).toMatchObject({ path: [{ id: root }] });
      expect(await getLibraryItem(db, owner, parentId)).toMatchObject({
        path: [{ id: root }, { id: customerId }],
      });
    }));

  it("付けた資料の重複と閲覧権限を処理し、外した後や完全消去後はつなぎを残さない", () =>
    fixture(async ({ db, owner, target, project }) => {
      const staff = await db.user.create({
        data: {
          id: newId(),
          email: newId() + "@example.invalid",
          role: "employee",
          customerAccess: true,
          acceptedAt: new Date(),
        },
      });
      const { id: itemId } = await createLibraryLink(db, owner, {
        parentId: null,
        name: "架空参照",
        url: "https://example.invalid",
      });
      const input = { itemId, target: project };
      const choices = (q: string) => libraryChoices(db, staff, q);
      expect((await choices("架空参照"))!.map((r) => r.id)).toEqual([itemId]);
      expect((await choices(""))!.every((r) => r.kind !== "folder")).toBe(true);
      await linkLibraryItem(db, staff, input);
      await linkLibraryItem(db, staff, input);
      expect(await db.libraryLink.count({ where: { itemId } })).toBe(1);
      const result = (await customerLibrary(db, staff, target))!;
      expect(result).toMatchObject({
        folderId: null,
        canAdd: true,
        total: 1,
        rows: [{ id: itemId, deal: "架空案件" }],
      });
      const linkId = result.rows[0]!.linkId!;
      await setLibraryAccess(db, owner, {
        ids: [itemId],
        access: { read: "office", edit: "office", members: [] },
      });
      expect(await customerLibrary(db, staff, target)).toMatchObject({ total: 0, rows: [] });
      await expect(unlinkLibraryItem(db, staff, { linkId })).rejects.toThrow();
      await unlinkLibraryItem(db, owner, { linkId });
      expect(await customerLibrary(db, owner, project)).toMatchObject({ total: 0 });
      await linkLibraryItem(db, owner, input);
      await linkLibraryItem(db, owner, { itemId, target });
      expect(await customerLibrary(db, owner, target)).toMatchObject({ total: 1 });
      await trashLibraryItems(db, owner, [itemId]);
      await purgeLibraryItems(db, owner, [itemId]);
      expect(await db.libraryLink.count({ where: { itemId } })).toBe(0);
    }));

  it("資料の機能が切でも統合元と案件の中身・前の版・ゴミ箱を消し、付けた資料を残す", () =>
    fixture(async ({ db, owner, customer, target, project }) => {
      const other = await createCustomer(db, { kind: "company", name: "架空統合元" }, options);
      await db.customer.update({
        where: { id: other.id },
        data: { createdAt: new Date(customer.createdAt.getTime() + 1000) },
      });
      const source = await openCustomerFolder(db, owner, { customerId: other.id });
      const folder = await openCustomerFolder(db, owner, project);
      const first = file(),
        second = file();
      const { id } = await addLibraryFile(db, owner, { parentId: folder.id, file: first });
      await replaceLibraryFile(db, owner, id, second, 0);
      await trashLibraryItems(db, owner, [id]);
      const { id: inside } = await createLibraryLink(db, owner, {
        parentId: source.id,
        name: "架空内部",
        url: "https://example.invalid",
      });
      const { id: itemId } = await createLibraryLink(db, owner, {
        parentId: null,
        name: "架空外部",
        url: "https://example.invalid",
      });
      await linkLibraryItem(db, owner, { itemId, target: { customerId: other.id } });
      await linkLibraryItem(db, owner, { itemId: inside, target: project });
      await db.libraryItem.update({
        where: { id: inside },
        data: { updatedAt: new Date("2027-01-01") },
      });
      await db.libraryItem.update({
        where: { id: itemId },
        data: { updatedAt: new Date("2027-01-02") },
      });
      const merge = await mergeCustomers(
        db,
        { a: revision(customer), b: revision(other), choices: { name: "a" } },
        options,
      );
      expect(await customerLibrary(db, owner, target)).toMatchObject({ total: 2 });
      const previewRows = (await customerLibrary(db, owner, target, 1))!;
      expect(previewRows.total).toBe(2);
      expect(previewRows.rows).toMatchObject([{ id: itemId }]);
      await setCompanyFeature(db, "library", false, options);
      const preview = await previewCustomerErase(db, merge.intoId, options);
      expect(preview.counts).toMatchObject({ files: 2, links: 1 });
      await eraseCustomer(db, preview, options);
      const purged = await db.libraryItem.findMany({
        where: { id: { in: [id, inside, folder.id, source.id] } },
      });
      expect(purged).toHaveLength(4);
      for (const item of purged) {
        expect(item.purgedAt).not.toBeNull();
        expect(item).toMatchObject({ name: "", customerId: null, dealId: null, parentId: null });
      }
      const versions = await db.libraryVersion.findMany({ where: { itemId: id } });
      expect(versions).toHaveLength(2);
      expect(versions.every((v) => v.storageKey === "" && v.originalName === "")).toBe(true);
      expect(
        await db.libraryPending.count({
          where: { storageKey: { in: [first.storageKey, second.storageKey] }, uploaderId: null },
        }),
      ).toBe(2);
      expect(await db.libraryLink.count({ where: { itemId } })).toBe(0);
      expect(await db.libraryItem.findUnique({ where: { id: itemId } })).toMatchObject({
        name: "架空外部",
        purgedAt: null,
      });
    }));
});
