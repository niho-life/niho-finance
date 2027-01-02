// Requires features: library
import { describe, expect, it } from "vitest";
import {
  addLibraryImage,
  copyLibraryItem,
  createLibraryDoc,
  createLibrarySheet,
  endLibraryEdit,
  getLibraryItem,
  libraryImage,
  listLibrary,
  newId,
  purgeLibraryItems,
  readLibraryBody,
  removeLibraryFiles,
  reserveLibraryUpload,
  restoreLibraryVersion,
  saveLibraryBody,
  setCompanyFeature,
  setLibraryAccess,
  startLibraryEdit,
  touchLibraryEdit,
  trashLibraryItems,
  type Db,
} from "../src";
import { docImages, docText, type LibraryDoc } from "../src/library-body";
import { testPrisma } from "./support/prisma";
import { hasTestDatabase } from "./support/database";

const rollback = new Error("rollback library body");
const time = (seconds = 0) => new Date(Date.UTC(2027, 0, 4, 0, 0, seconds));
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const image = (id: string) => ({ type: "doc", content: [{ type: "image", attrs: { id } }] });

async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  await setCompanyFeature(db, "library", true, { actor: owner.email });
  const staff = await db.user.create({
    data: {
      id: newId(),
      role: "employee",
      name: "鈴木",
      email: newId() + "@example.invalid",
      acceptedAt: time(),
    },
  });
  const create = async () =>
    (
      await createLibraryDoc(
        db,
        owner,
        { parentId: null, name: newId(), template: "blank" },
        time(),
      )
    ).id;
  const id = await create();
  const start = (seconds = 0) => startLibraryEdit(db, staff, id, { key: "first" }, time(seconds));
  const save = (seq: number, body: unknown, seconds = 1) =>
    saveLibraryBody(db, staff, id, { key: "first", seq, body }, time(seconds));
  const history = async () => (await getLibraryItem(db, owner, id))!.versions;
  const upload = async (seconds = 0) => {
    const storageKey = "library/2027/01/" + newId();
    await reserveLibraryUpload(db, staff, storageKey, { imageFor: id });
    const file = { storageKey, mime: "image/png", byteSize: 100, sha256: "a".repeat(64) };
    return {
      ...(await addLibraryImage(db, staff, { imageFor: id, file }, time(seconds))),
      storageKey,
    };
  };
  return { db, owner, staff, id, create, start, save, history, upload };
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

describe.skipIf(!hasTestDatabase)("資料の文書と表", () => {
  it("別の人と別のタブを止め、期限切れ後も本人の保存を受け付ける", () =>
    fixture(async ({ db, owner, staff, id, start, save, history }) => {
      expect(await start()).toMatchObject({ ok: true, seq: 0 });
      for (const user of [owner, staff])
        expect(await startLibraryEdit(db, user, id, { key: "second" }, time(119))).toEqual({
          ok: false,
          editing: { name: "鈴木", mine: user.id === staff.id },
        });
      expect((await readLibraryBody(db, staff, id, undefined, time(119)))?.editing).toEqual({
        name: "鈴木",
        mine: true,
        until: time(120),
      });
      expect((await readLibraryBody(db, staff, id, undefined, time(120)))?.editing).toBeNull();
      expect(await save(0, doc("追記"), 121)).toEqual({ ok: true, seq: 1 });
      expect(await save(0, doc("古い"), 122)).toEqual({ ok: false, reason: "stale" });
      expect(await touchLibraryEdit(db, staff, id, { key: "first" }, time(200))).toEqual({
        ok: true,
      });
      expect(await startLibraryEdit(db, owner, id, { key: "second" }, time(319))).toMatchObject({
        ok: false,
      });
      expect(await startLibraryEdit(db, owner, id, { key: "second" }, time(320))).toMatchObject({
        ok: true,
        seq: 1,
      });
      expect((await history())[0]).toMatchObject({ no: 2, createdBy: "鈴木" });
      expect(await save(1, doc("遅れた保存"), 321)).toEqual({ ok: false, reason: "taken" });
    }));
  it("引き継ぎ前の版に前の編集者を残し、古い鍵で終了させない", () =>
    fixture(async ({ db, owner, staff, id, start, save, history }) => {
      await start();
      await save(0, doc("記録"));
      expect(
        await startLibraryEdit(db, owner, id, { key: "second", takeOver: true }, time(5)),
      ).toEqual({ ok: true, seq: 1, body: doc("記録") });
      await endLibraryEdit(db, staff, id, { key: "first" }, time(6));
      expect(await save(1, doc("遅れた保存"), 7)).toEqual({ ok: false, reason: "taken" });
      expect((await history())[0]).toMatchObject({ no: 2, createdBy: "鈴木" });
      expect((await readLibraryBody(db, owner, id, undefined, time(7)))?.editing?.mine).toBe(true);
      const logs = await db.auditLog.findMany({ where: { entity: "library", entityId: id } });
      expect(logs.map((l) => l.action).sort()).toEqual([
        "library.create",
        "library.takeover",
        "library.version",
      ]);
      expect(JSON.stringify(logs)).not.toContain("記録");
    }));
  it("10分と終了時に変更があった分だけ版を作り、revisionを維持する", () =>
    fixture(async ({ db, staff, id, start, save, history }) => {
      await start();
      await save(0, doc("最初"), 599);
      expect(await history()).toHaveLength(1);
      await save(1, doc("次"), 600);
      expect(await history()).toHaveLength(2);
      expect(await save(2, doc("次"), 601)).toEqual({ ok: true, seq: 2 });
      await endLibraryEdit(db, staff, id, { key: "first" }, time(602));
      expect(await history()).toHaveLength(2);
      await start(603);
      await save(2, doc("最後"), 604);
      await endLibraryEdit(db, staff, id, { key: "first" }, time(605));
      expect(await history()).toHaveLength(3);
      expect(await db.libraryItem.findUnique({ where: { id } })).toMatchObject({
        revision: 0,
        updatedAt: time(604),
        updatedById: staff.id,
      });
      expect(await readLibraryBody(db, staff, id)).toMatchObject({
        seq: 3,
        editing: null,
        latestVersionMatches: true,
      });
    }));
  it("未版化の本文を残してから戻し、他人の有効な印がある間は止める", () =>
    fixture(async ({ db, owner, staff, id, start, save, history }) => {
      const original = (await history())[0]!;
      await start();
      await save(0, doc("書いた直後"));
      expect(await readLibraryBody(db, owner, id)).toMatchObject({ latestVersionMatches: false });
      await expect(restoreLibraryVersion(db, owner, id, original.id, 0, time(2))).rejects.toThrow(
        "鈴木さんが編集中です",
      );
      await restoreLibraryVersion(db, staff, id, original.id, 0, time(3));
      const versions = await history();
      expect(versions).toHaveLength(3);
      expect(versions[0]).toMatchObject({ current: true, restoredFromNo: 1 });
      expect(await readLibraryBody(db, owner, id, versions[1]!.id)).toMatchObject({
        body: doc("書いた直後"),
      });
      expect(await readLibraryBody(db, owner, id)).toMatchObject({
        body: { content: [{ type: "paragraph", content: [] }] },
        seq: 2,
        latestVersionMatches: true,
      });
    }));
  it("表を保存して複製し、列と行の識別子で値を保つ", () =>
    fixture(async ({ db, owner }) => {
      const { id } = await createLibrarySheet(
        db,
        owner,
        { parentId: null, name: "架空の表" },
        time(),
      );
      const current = await readLibraryBody(db, owner, id);
      if (current?.kind !== "sheet") throw new Error("sheet");
      const { body } = current;
      body.rows[0]!.cells[body.columns[0]!.id] = "検索語";
      await startLibraryEdit(db, owner, id, { key: "sheet" }, time());
      await saveLibraryBody(db, owner, id, { key: "sheet", seq: 0, body }, time(2));
      const copy = await copyLibraryItem(db, owner, id);
      expect(await readLibraryBody(db, owner, copy.id)).toMatchObject({
        kind: "sheet",
        body,
        seq: 0,
      });
      expect((await db.libraryBody.findUniqueOrThrow({ where: { itemId: id } })).text).toContain(
        "検索語",
      );
    }));
  it("見える本文だけから前後40字を返し、閲覧者・給与明細のみ・無効・機能切を制限する", () =>
    fixture(async ({ db, owner, staff, id, create, start, save }) => {
      const hidden = await create();
      const q = newId();
      await start();
      await save(0, doc("前".repeat(50) + q + "後".repeat(50)));
      await startLibraryEdit(db, owner, hidden, { key: "hidden" }, time());
      await saveLibraryBody(
        db,
        owner,
        hidden,
        { key: "hidden", seq: 0, body: doc(q + "非公開") },
        time(1),
      );
      await setLibraryAccess(db, owner, {
        ids: [hidden],
        access: { read: "office", edit: "office", members: [] },
      });
      await setLibraryAccess(db, owner, {
        ids: [id],
        access: { read: "all", edit: "office", members: [] },
      });
      const result = await listLibrary(db, staff, { folderId: null, sort: "name", page: 1, q });
      expect(result?.total).toBe(1);
      expect(result?.rows[0]).toMatchObject({ id, excerpt: "前".repeat(40) + q + "後".repeat(40) });
      expect(await readLibraryBody(db, staff, hidden)).toBeNull();
      await expect(start()).rejects.toThrow("資料が見つかりません");
      await expect(reserveLibraryUpload(db, staff, newId(), { imageFor: id })).rejects.toThrow(
        "資料が見つかりません",
      );
      expect(await readLibraryBody(db, { ...staff, payrollOnly: true }, id)).toBeNull();
      await db.user.update({ where: { id: staff.id }, data: { isActive: false } });
      expect(await readLibraryBody(db, staff, id)).toBeNull();
      await setCompanyFeature(db, "library", false, { actor: owner.email });
      expect(await readLibraryBody(db, owner, id)).toBeNull();
      await expect(startLibraryEdit(db, owner, id, { key: "test" })).rejects.toThrow(
        "資料が見つかりません",
      );
    }));
  it("画像の参照を資料ごとに限定し、最後の複製の削除時にだけ保管先を消す", () =>
    fixture(async ({ db, owner, id, create, start, save, upload }) => {
      const photo = await upload();
      const other = await create();
      expect(await libraryImage(db, owner, other, photo.id)).toBeNull();
      await start();
      await save(0, image(photo.id));
      const copy = await copyLibraryItem(db, owner, id);
      const body = (await readLibraryBody(db, owner, copy.id))!.body as LibraryDoc;
      const [copyImage] = docImages(body);
      expect(copyImage).toBeTruthy();
      expect(copyImage).not.toBe(photo.id);
      expect(await libraryImage(db, owner, copy.id, copyImage!)).toMatchObject({
        storageKey: photo.storageKey,
      });
      expect(await libraryImage(db, owner, copy.id, photo.id)).toBeNull();
      await save(1, image(copyImage!));
      expect(docImages((await readLibraryBody(db, owner, id))!.body as LibraryDoc)).toEqual([]);
      await trashLibraryItems(db, owner, [id, copy.id]);
      expect((await purgeLibraryItems(db, owner, [id])).keys).toEqual([]);
      expect(await db.libraryBody.findUnique({ where: { itemId: id } })).toBeNull();
      expect(
        (await db.libraryVersion.findMany({ where: { itemId: id } })).every((v) => v.body === null),
      ).toBe(true);
      const { keys } = await purgeLibraryItems(db, owner, [copy.id]);
      expect(keys).toEqual([photo.storageKey]);
      const removed: string[] = [];
      const remove = (key: string) => {
        removed.push(key);
        return Promise.resolve();
      };
      await removeLibraryFiles(db, remove, keys);
      await removeLibraryFiles(db, remove, keys);
      expect(removed).toEqual([photo.storageKey]);
    }));
  it("1日経った未使用の画像を整理し、過去の版と新しい画像を残す", () =>
    fixture(async ({ db, owner, staff, id, start, save, upload, history }) => {
      const previous = await upload();
      const unused = await upload();
      const recent = await upload(1);
      await start();
      await save(0, image(previous.id));
      await endLibraryEdit(db, staff, id, { key: "first" }, time(2));
      await start(3);
      await save(1, doc("差し替え"), 4);
      const removed: string[] = [];
      await removeLibraryFiles(
        db,
        (key) => {
          removed.push(key);
          return Promise.resolve();
        },
        undefined,
        time(86400),
      );
      expect(removed).toContain(unused.storageKey);
      expect(removed).not.toContain(previous.storageKey);
      expect(removed).not.toContain(recent.storageKey);
      expect(await libraryImage(db, owner, id, previous.id)).toBeTruthy();
      expect(await libraryImage(db, owner, id, recent.id)).toBeTruthy();
      expect(await libraryImage(db, owner, id, unused.id)).toBeNull();
      const old = await readLibraryBody(db, owner, id, (await history())[0]!.id);
      expect(docImages(old!.body as LibraryDoc)).toEqual([previous.id]);
      expect(docText((await readLibraryBody(db, owner, id))!.body as LibraryDoc)).toBe("差し替え");
    }));
});
