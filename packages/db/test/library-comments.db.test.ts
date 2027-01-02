// Requires features: library
import { describe, expect, it } from "vitest";
import {
  addLibraryComment,
  createLibraryDoc,
  deleteLibraryComment,
  editLibraryComment,
  libraryComments,
  newId,
  purgeLibraryItems,
  resolveLibraryComment,
  setCompanyFeature,
  setLibraryAccess,
  trashLibraryItems,
  visibleLibraryCommentNotices,
  type Db,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const rollback = new Error("rollback comments");
const kind = "library_comment";
const anchor = { quote: "選んだ文", before: "直前", after: "直後" };
const message = { body: "架空の質問", mentions: [] };
const time = new Date("2027-01-10T00:00:00Z");

async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  await setCompanyFeature(db, "library", true, { actor: owner.email });
  const create = (name: string, role: "viewer" | "employee") =>
    db.user.create({
      data: { id: newId(), role, name, email: newId() + "@example.invalid", acceptedAt: time },
    });
  const viewer = await create("閲覧者", "viewer");
  const staff = await create("担当者", "employee");
  const outsider = await create("対象外", "employee");
  const { id: itemId } = await createLibraryDoc(db, owner, {
    parentId: null,
    name: "架空の資料",
    template: "blank",
  });
  const allow = (userIds: string[]) =>
    setLibraryAccess(db, owner, {
      ids: [itemId],
      confirmed: true,
      access: {
        read: "people",
        edit: "people",
        members: userIds.map((userId) => ({ userId, canEdit: false })),
      },
    });
  await allow([staff.id, viewer.id]);
  const read = async () => (await libraryComments(db, viewer, itemId))!;
  const add = (input: Partial<Parameters<typeof addLibraryComment>[2]> = {}, now = time) =>
    addLibraryComment(db, viewer, { itemId, ...message, ...input }, now);
  const notices = (recipientId: string) =>
    visibleLibraryCommentNotices(db, recipientId, kind, [itemId]);
  return { db, itemId, viewer, staff, outsider, owner, allow, read, add, notices };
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

describe.skipIf(!hasTestDatabase)("資料のコメント", () => {
  it("閲覧だけでも書ける。対象外の人は読めず、書けない。資料の版と更新情報を保つ", () =>
    fixture(async ({ db, itemId, viewer, outsider, owner, read, add }) => {
      const detail = () =>
        db.libraryItem.findUniqueOrThrow({
          where: { id: itemId },
          select: { revision: true, updatedAt: true, updatedById: true, currentVersionId: true },
        });
      const before = await detail();
      const { id } = await add({ anchor });
      expect(await read()).toMatchObject({
        canComment: true,
        threads: [{ id, anchor, canEdit: true, canDelete: true }],
      });
      expect(await libraryComments(db, outsider, itemId)).toBeNull();
      await expect(addLibraryComment(db, outsider, { itemId, ...message })).rejects.toThrow();
      await expect(editLibraryComment(db, outsider, { id, ...message })).rejects.toThrow();
      await expect(editLibraryComment(db, owner, { id, ...message })).rejects.toThrow();
      await editLibraryComment(db, viewer, { id, ...message, body: "編集後" });
      await resolveLibraryComment(db, viewer, { id, resolved: true });
      await deleteLibraryComment(db, owner, { id });
      expect((await read()).threads).toEqual([]);
      expect(await detail()).toEqual(before);
      const logs = await db.auditLog.findMany({
        where: { entity: "library", entityId: itemId, action: { startsWith: "library.comment." } },
      });
      expect(logs.map((log) => log.action).sort()).toEqual([
        "library.comment.add",
        "library.comment.delete",
        "library.comment.edit",
        "library.comment.resolve",
      ]);
      expect(JSON.stringify(logs)).not.toMatch(/架空の質問|編集後|選んだ文/);
    }));

  it("返信は一段だけ。解決後の返信で再開し、消した親は返信がある間だけ残す", () =>
    fixture(async ({ db, itemId, staff, viewer, read, add }) => {
      const { id } = await add({ anchor });
      await resolveLibraryComment(db, staff, { id, resolved: true }, time);
      expect((await read()).threads[0]).toMatchObject({
        resolvedAt: time,
        resolvedBy: { id: staff.id, name: staff.name },
      });
      const reply = await addLibraryComment(db, staff, { itemId, threadId: id, ...message }, time);
      expect((await read()).threads[0]).toMatchObject({
        resolvedAt: null,
        resolvedBy: null,
        replies: [{ id: reply.id, canEdit: false, canDelete: false }],
      });
      await expect(add({ threadId: reply.id })).rejects.toThrow();
      await expect(add({ threadId: id, anchor })).rejects.toThrow();
      await expect(deleteLibraryComment(db, viewer, reply)).rejects.toThrow();
      await deleteLibraryComment(db, viewer, { id });
      expect((await read()).threads[0]).toMatchObject({
        deleted: true,
        body: "",
        anchor: null,
        mentions: [],
        replies: [{ id: reply.id }],
      });
      await resolveLibraryComment(db, staff, { id, resolved: true }, time);
      expect((await read()).threads[0]).toMatchObject({ resolvedAt: time });
      const continued = await add({ threadId: id });
      expect((await read()).threads[0]).toMatchObject({ resolvedAt: null });
      await resolveLibraryComment(db, viewer, { id, resolved: true }, time);
      await resolveLibraryComment(db, viewer, { id, resolved: false }, time);
      await expect(editLibraryComment(db, viewer, { id, ...message })).rejects.toThrow();
      await deleteLibraryComment(db, viewer, continued);
      await deleteLibraryComment(db, staff, reply);
      expect((await read()).threads).toEqual([]);
      await expect(add({ threadId: id })).rejects.toThrow();
      await expect(resolveLibraryComment(db, viewer, { id, resolved: true })).rejects.toThrow();
    }));

  it("閲覧できる人だけを呼び、編集や返信で相手が重なっても一人一回だけ知らせる", () =>
    fixture(async ({ db, itemId, owner, staff, viewer, outsider, allow, read, add, notices }) => {
      const people = (await read()).people.map((p) => p.id);
      expect(people).toContain(staff.id);
      expect(people).not.toContain(viewer.id);
      expect(people).not.toContain(outsider.id);
      expect((await libraryComments(db, owner, itemId))!.people.map((p) => p.id)).toContain(
        viewer.id,
      );
      await expect(add({ mentions: [staff.id, outsider.id] })).rejects.toThrow();
      const body = "@担当者 質問です";
      const { id } = await add({ body, mentions: [staff.id, staff.id, owner.id] });
      const edit = (mentions: string[]) => editLibraryComment(db, viewer, { id, body, mentions });
      await edit([]);
      await edit([staff.id]);
      const reply = await addLibraryComment(db, owner, {
        itemId,
        threadId: id,
        body,
        mentions: [staff.id],
      });
      const queued = await db.notification.findMany({ where: { kind, resourceId: itemId } });
      expect(queued.map((n) => n.eventKey).sort()).toEqual(
        [
          [kind, id, owner.id],
          [kind, id, staff.id],
          [kind, reply.id, staff.id],
          [kind, reply.id, viewer.id],
        ]
          .map((parts) => parts.join(":"))
          .sort(),
      );
      expect(queued.every((n) => n.detail === null)).toBe(true);
      expect(await notices(staff.id)).toHaveLength(2);
      await db.notification.updateMany({
        where: { eventKey: [kind, id, staff.id].join(":") },
        data: { deliveryId: "first" },
      });
      expect(await visibleLibraryCommentNotices(db, staff.id, kind, [itemId], "first")).toEqual([
        { id: itemId, detail: "架空の資料", commentId: id },
      ]);
      await deleteLibraryComment(db, owner, reply);
      expect(await notices(staff.id)).toEqual([
        { id: itemId, detail: "架空の資料", commentId: id },
      ]);
      await allow([viewer.id]);
      expect(await notices(staff.id)).toEqual([]);
      expect((await read()).threads[0]?.mentions).toEqual([{ id: staff.id, name: staff.name }]);
    }));

  it("同じ場所への二重押しをまとめ、別の場所や10秒を過ぎた投稿は残す", () =>
    fixture(async ({ add, read }) => {
      const first = await add();
      expect(await add({}, new Date(time.getTime() + 10000))).toEqual(first);
      expect(await add({ anchor })).not.toEqual(first);
      expect(await add({}, new Date(time.getTime() + 10001))).not.toEqual(first);
      expect((await read()).threads).toHaveLength(3);
    }));

  it("ゴミ箱では読み取りだけ。完全削除で返信も消す", () =>
    fixture(async ({ db, itemId, owner, read, add }) => {
      const { id } = await add();
      await add({ threadId: id });
      await trashLibraryItems(db, owner, [itemId]);
      expect(await read()).toMatchObject({
        canComment: false,
        threads: [{ canEdit: false, canDelete: false }],
      });
      await expect(add()).rejects.toThrow();
      await purgeLibraryItems(db, owner, [itemId]);
      expect(await db.libraryComment.count({ where: { itemId } })).toBe(0);
      expect(await libraryComments(db, owner, itemId)).toBeNull();
    }));
});
