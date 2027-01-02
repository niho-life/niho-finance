// Requires features: library
import { describe, expect, it } from "vitest";
import {
  addLibraryFile,
  copyLibraryItem,
  createLibraryFolder,
  createLibraryLink,
  getLibraryItem,
  libraryAccessOf,
  libraryFile,
  libraryExportTree,
  libraryExportItem,
  recordLibraryExport,
  createLibraryDoc,
  libraryFolders,
  libraryPeople,
  LibraryAccessWidens,
  listLibrary,
  listLibraryTrash,
  moveLibraryItems,
  newId,
  previewLibraryAccess,
  purgeLibraryItems,
  removeLibraryFiles,
  replaceLibraryFile,
  saveLibraryFileEdit,
  reserveLibraryUpload,
  renameLibraryItem,
  LibraryVersionMoved,
  restoreLibraryItems,
  restoreLibraryVersion,
  setCompanyFeature,
  setLibraryAccess,
  trashLibraryItems,
  type Db,
  type UserRole,
} from "../src";
import { testPrisma } from "./support/prisma";
import { hasTestDatabase } from "./support/database";

const rollback = new Error("rollback library");

async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  await setCompanyFeature(db, "library", true, { actor: owner.email });
  const create = (role: UserRole) =>
    db.user.create({
      data: { id: newId(), role, email: newId() + "@example.invalid", acceptedAt: new Date() },
    });
  const staff = await create("employee");
  const viewer = await create("viewer");
  const folder = async (parentId: string | null = null) =>
    (await createLibraryFolder(db, owner, { parentId, name: newId() })).id;
  const restrict = (id: string) =>
    setLibraryAccess(db, owner, {
      ids: [id],
      access: { read: "office", edit: "office", members: [] },
    });
  const list = (folderId: string | null = null, q?: string) =>
    listLibrary(db, staff, { folderId, sort: "name", page: 1, q, within: true });
  return { db, owner, staff, viewer, folder, restrict, list };
}

async function fixture(test: (data: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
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

function file() {
  return {
    storageKey: "library/2027/01/" + newId(),
    originalName: "資料.pdf",
    sha256: "a".repeat(64),
    mime: "application/pdf",
    byteSize: 100,
  };
}

describe.skipIf(!hasTestDatabase)("資料", () => {
  it("書き出しは見える資料だけを数え、版と監査を分ける", () =>
    fixture(async ({ db, owner, staff, folder, restrict }) => {
      const root = await folder();
      const child = await folder(root);
      const { id } = await addLibraryFile(db, owner, { parentId: child, file: file() });
      const hidden = await addLibraryFile(db, owner, { parentId: child, file: file() });
      await restrict(hidden.id);
      const doc = await createLibraryDoc(db, owner, {
        parentId: child,
        name: "例",
        template: "blank",
      });
      const before = (await libraryExportItem(db, staff, doc.id))!;
      const version = (await getLibraryItem(db, owner, doc.id))!.versions[0]!.id;
      const current = {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "新しい版" }] },
          { type: "image", attrs: { id: newId(), alt: "" } },
        ],
      };
      const shown = String(current.content[1]!.attrs!.id);
      // The one that is no longer in the document is not counted.
      await db.libraryImage.createMany({
        data: [shown, newId()].map((id) => ({
          ...{ id, itemId: doc.id, createdById: owner.id, storageKey: "library/2027/01/" + id },
          ...{ mime: "image/png", byteSize: 1_000_000, sha256: "a".repeat(64) },
        })),
      });
      await db.libraryBody.update({ where: { itemId: doc.id }, data: { body: current } });
      expect(await libraryExportItem(db, staff, doc.id)).toMatchObject({
        body: current,
        images: [{ id: shown }],
      });
      expect(await libraryExportItem(db, staff, doc.id, version)).toEqual(before);
      expect(await libraryExportItem(db, staff, hidden.id)).toBeNull();
      const tree = (await libraryExportTree(db, staff, [root, id, hidden.id]))!;
      const { bytes } = tree;
      expect(Math.round(bytes / 1000)).toBe(1000);
      expect(tree.entries.map((e) => e.item.id).sort()).toEqual([root, child, id, doc.id].sort());
      expect(tree).toMatchObject({
        count: 2,
        bytes,
        folders: [{ id: child, count: 2, bytes }],
        tooLarge: false,
      });
      await recordLibraryExport(db, staff, tree.ids, "zip", tree.count);
      const logs = await db.auditLog.findMany({
        where: { entityId: root, action: "library.export" },
      });
      expect(logs).toHaveLength(1);
      expect(logs[0]?.after).toEqual({ ids: [root], format: "zip", count: 2 });
    }));
  it("ファイルの編集は名前の変更を通し、先に保存された版・編集権限のない人・見えない資料を拒む", () =>
    fixture(async ({ db, owner, staff, viewer, restrict }) => {
      const initial = { ...file(), originalName: "資料.txt", mime: "text/plain" };
      const { id } = await addLibraryFile(db, owner, { parentId: null, file: initial });
      const before = (await libraryFile(db, owner, id))!;
      const edit = { ...initial, storageKey: file().storageKey };
      await reserveLibraryUpload(db, owner, edit.storageKey, {
        itemId: id,
        versionId: before.versionId,
      });
      await renameLibraryItem(db, owner, { id, name: "新しい名前.txt", revision: 0 });
      const saved = await saveLibraryFileEdit(db, owner, id, edit, before.versionId);
      expect(saved.versionId).not.toBe(before.versionId);
      expect(await libraryFile(db, owner, id, before.versionId)).toMatchObject({ canEdit: false });
      expect(await libraryFile(db, owner, id)).toMatchObject({
        canEdit: true,
        versionId: saved.versionId,
      });
      await expect(
        saveLibraryFileEdit(db, owner, id, edit, before.versionId),
      ).rejects.toBeInstanceOf(LibraryVersionMoved);
      await setLibraryAccess(db, owner, {
        ids: [id],
        access: { read: "all", edit: "office", members: [] },
      });
      expect(await libraryFile(db, staff, id)).toMatchObject({ canEdit: false });
      await expect(saveLibraryFileEdit(db, staff, id, edit, saved.versionId)).rejects.toThrow(
        "資料が見つかりません",
      );
      await restrict(id);
      expect(await libraryFile(db, viewer, id)).toBeNull();
      await expect(saveLibraryFileEdit(db, viewer, id, edit, saved.versionId)).rejects.toThrow(
        "資料が見つかりません",
      );
    }));

  it("見えない資料・件数・道筋・移動先・版・ゴミ箱を隠し、個別に公開した資料は最上位に出す", () =>
    fixture(async ({ db, owner, staff, viewer, folder, restrict, list }) => {
      const parent = await folder();
      const child = await folder(parent);
      const { id } = await addLibraryFile(db, owner, { parentId: child, file: file() });
      const before = (await list())!.total;
      await restrict(parent);
      expect(await list(parent)).toBeNull();
      expect((await list())!.total).toBe(before - 1);
      expect((await list(null, "資料.pdf"))!.rows.some((r) => r.id === id)).toBe(false);
      expect(await libraryFile(db, staff, id)).toBeNull();
      expect(await getLibraryItem(db, staff, id)).toBeNull();
      expect(await libraryAccessOf(db, staff, [id])).toBeNull();
      expect((await libraryFolders(db, staff)).some((f) => f.id === parent || f.id === child)).toBe(
        false,
      );
      await setLibraryAccess(db, owner, {
        ids: [id],
        access: {
          read: "people",
          edit: "people",
          members: [
            { userId: staff.id, canEdit: false },
            { userId: viewer.id, canEdit: true },
          ],
        },
        confirmed: true,
      });
      expect((await list())!.rows.find((i) => i.id === id)?.path).toEqual([]);
      expect((await list(null, "資料.pdf"))!.rows.find((i) => i.id === id)?.canEdit).toBe(false);
      expect(await libraryFile(db, viewer, id)).toBeTruthy();
      // フォルダが見えなくても、任された資料は直せる。複製はフォルダの権限が要る。
      expect(await getLibraryItem(db, viewer, id)).toMatchObject({
        canEdit: true,
        canCopy: false,
        canSetAccess: false,
      });
      await replaceLibraryFile(db, viewer, id, file(), 1);
      await expect(copyLibraryItem(db, viewer, id)).rejects.toThrow("資料が見つかりません");
      await expect(replaceLibraryFile(db, staff, id, file(), 2)).rejects.toThrow(
        "資料が見つかりません",
      );
      // 誰も選ばなければ、管理者だけになる。
      const only = { read: "people", edit: "people", members: [] } as const;
      await setLibraryAccess(db, owner, { ids: [id], access: { ...only, members: [] } });
      expect(await libraryFile(db, viewer, id)).toBeNull();
      expect(await libraryFile(db, owner, id)).toBeTruthy();
      expect((await libraryAccessOf(db, owner, [id]))!.people.some((p) => p.id === owner.id)).toBe(
        false,
      );
      await trashLibraryItems(db, owner, [parent]);
      expect((await listLibraryTrash(db, staff, 1)).rows.some((r) => r.id === parent)).toBe(false);
      expect((await listLibraryTrash(db, owner, 1)).rows.find((r) => r.id === parent)?.inside).toBe(
        2,
      );
    }));
  it("移動と設定の変更で増える人を示し、確認しない限り保存しない", () =>
    fixture(async ({ db, owner, staff, folder, restrict }) => {
      const parent = await folder();
      await restrict(parent);
      const id = await folder(parent);
      const ids = [id];
      const preview = await previewLibraryAccess(db, owner, { ids, change: { parentId: null } });
      expect(preview.added.map((p) => p.id)).toContain(staff.id);
      await expect(
        moveLibraryItems(db, owner, { ids, parentId: null, confirmed: false }),
      ).rejects.toBeInstanceOf(LibraryAccessWidens);
      expect(await getLibraryItem(db, staff, id)).toBeNull();
      await expect(
        setLibraryAccess(db, owner, { ids, access: { read: "all", edit: "readers", members: [] } }),
      ).rejects.toBeInstanceOf(LibraryAccessWidens);
      await setLibraryAccess(db, owner, {
        ids,
        access: { read: "all", edit: "readers", members: [] },
        confirmed: true,
      });
      expect(
        (await previewLibraryAccess(db, owner, { ids, change: { parentId: null } })).added,
      ).toEqual([]);
    }));
  it("閲覧だけの資料を編集できるフォルダで複製し、ゴミ箱の子を個別に戻す", () =>
    fixture(async ({ db, owner, staff, folder, restrict }) => {
      const writable = await folder();
      const { id } = await addLibraryFile(db, owner, { parentId: writable, file: file() });
      await setLibraryAccess(db, owner, {
        ids: [id],
        access: { read: "all", edit: "office", members: [] },
      });
      expect(await getLibraryItem(db, staff, id)).toMatchObject({ canEdit: false, canCopy: true });
      const copy = await copyLibraryItem(db, staff, id);
      expect(await getLibraryItem(db, owner, copy.id)).toMatchObject({ name: "資料.pdf" });
      await expect(replaceLibraryFile(db, staff, id, file(), 1)).rejects.toThrow(
        "資料が見つかりません",
      );

      const hidden = await folder();
      await restrict(hidden);
      const child = await folder(hidden);
      await setLibraryAccess(db, owner, {
        ids: [child],
        access: { read: "people", edit: "people", members: [{ userId: staff.id, canEdit: true }] },
        confirmed: true,
      });
      await trashLibraryItems(db, owner, [hidden]);
      const trash = await listLibraryTrash(db, staff, 1);
      expect(trash.rows.some((row) => row.id === hidden)).toBe(false);
      expect(trash.rows.some((row) => row.id === child)).toBe(true);
      await restoreLibraryItems(db, staff, [child], { confirmed: false });
      expect(await getLibraryItem(db, staff, child)).toMatchObject({ path: [] });
    }));
  it("親の循環と子孫を含めた9階層目を拒む", () =>
    fixture(async ({ db, owner, folder }) => {
      const root = await folder();
      const child = await folder(root);
      await expect(moveLibraryItems(db, owner, { ids: [root], parentId: child })).rejects.toThrow(
        "自分の中",
      );
      let parent = await folder();
      for (let i = 1; i < 8; i++) parent = await folder(parent);
      await expect(folder(parent)).rejects.toThrow("8階層");
      const parentId = (await getLibraryItem(db, owner, parent))!.path.at(-1)!.id;
      await expect(moveLibraryItems(db, owner, { ids: [root], parentId })).rejects.toThrow("8階層");
    }));
  it("フォルダの一括復元と中の1件の復元で権限を保つ", () =>
    fixture(async ({ db, owner, staff, folder, restrict }) => {
      const parent = await folder();
      await restrict(parent);
      const id = await folder(parent);
      const other = await folder(parent);
      await trashLibraryItems(db, owner, [parent]);
      await restoreLibraryItems(db, owner, [id], { confirmed: false });
      expect(await getLibraryItem(db, staff, id)).toBeNull();
      expect(await libraryAccessOf(db, owner, [id])).toMatchObject({ own: { read: "office" } });
      await restoreLibraryItems(db, owner, [parent], { confirmed: false });
      expect((await getLibraryItem(db, owner, other))!.path[0]?.id).toBe(parent);
      await trashLibraryItems(db, owner, [other]);
      await setLibraryAccess(db, owner, { ids: [parent], access: null, confirmed: true });
      await expect(
        restoreLibraryItems(db, owner, [other], { confirmed: false }),
      ).rejects.toBeInstanceOf(LibraryAccessWidens);
    }));
  it("前の版と複製の共有鍵を保ち、最後の削除後は再試行できる", () =>
    fixture(async ({ db, owner }) => {
      const first = file();
      const { id } = await addLibraryFile(db, owner, { parentId: null, file: first });
      const original = (await getLibraryItem(db, owner, id))!.versions[0]!;
      const second = file();
      await replaceLibraryFile(db, owner, id, second, 0);
      await expect(replaceLibraryFile(db, owner, id, file(), 0)).rejects.toThrow(
        "変更されています",
      );
      expect((await libraryFile(db, owner, id, original.id))?.storageKey).toBe(first.storageKey);
      await restoreLibraryVersion(db, owner, id, original.id, 1);
      expect((await getLibraryItem(db, owner, id))!.versions[0]).toMatchObject({
        no: 3,
        restoredFromNo: 1,
      });
      const copy = await copyLibraryItem(db, owner, id);
      await trashLibraryItems(db, owner, [id, copy.id]);
      expect((await purgeLibraryItems(db, owner, [id])).keys).toEqual([second.storageKey]);
      expect(await db.libraryItem.findUnique({ where: { id } })).toMatchObject({
        name: "",
        searchText: "",
        note: null,
        url: null,
      });
      expect(await db.libraryVersion.findMany({ where: { itemId: id } })).toEqual(
        Array(3).fill(expect.objectContaining({ storageKey: "", originalName: "" })),
      );
      expect((await purgeLibraryItems(db, owner, [copy.id])).keys).toEqual([first.storageKey]);
      const keys = [first.storageKey];
      expect(await removeLibraryFiles(db, () => Promise.reject(new Error("failed")), keys)).toEqual(
        { failed: 1 },
      );
      expect(await removeLibraryFiles(db, () => Promise.resolve(), keys)).toEqual({ failed: 0 });
      expect(
        await db.libraryPending.findUnique({ where: { storageKey: first.storageKey } }),
      ).toBeNull();
    }));
  it("退職者と無効な人を候補から外し、機能が切なら読めず書けない", () =>
    fixture(async ({ db, owner, staff }) => {
      const employee = await db.employee.create({
        data: {
          id: newId(),
          name: "架空",
          kind: "employee",
          birthDate: new Date("1985-01-01"),
          basePay: 200000n,
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
          leftOn: new Date("2024-01-01"),
        },
      });
      await db.user.update({ where: { id: staff.id }, data: { employeeId: employee.id } });
      const inactive = await db.user.create({
        data: {
          id: newId(),
          email: newId() + "@example.invalid",
          role: "employee",
          isActive: false,
        },
      });
      const people = await libraryPeople(db);
      expect(people.some((p) => p.id === staff.id || p.id === inactive.id)).toBe(false);
      const { id } = await createLibraryLink(db, owner, {
        parentId: null,
        name: "例",
        url: "https://example.invalid",
      });
      await setCompanyFeature(db, "library", false, { actor: owner.email });
      expect(await getLibraryItem(db, owner, id)).toBeNull();
      await expect(trashLibraryItems(db, owner, [id])).rejects.toThrow("資料が見つかりません");
    }));
  it("同じ版への同時の差し替えは1件だけ通す", async () => {
    const db = testPrisma();
    const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
    const company = await db.company.findFirstOrThrow();
    await setCompanyFeature(db, "library", true, { actor: owner.email });
    const { id } = await addLibraryFile(db, owner, { parentId: null, file: file() });
    try {
      const results = await Promise.allSettled([
        replaceLibraryFile(db, owner, id, file(), 0),
        replaceLibraryFile(db, owner, id, file(), 0),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((await getLibraryItem(db, owner, id))!.versions).toHaveLength(2);
    } finally {
      await trashLibraryItems(db, owner, [id]);
      await purgeLibraryItems(db, owner, [id]);
      await setCompanyFeature(db, "library", company.libraryEnabled, { actor: owner.email });
    }
  });
});
