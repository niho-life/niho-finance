// Requires features: library
import { describe, expect, it } from "vitest";
import {
  confirmLibraryItem,
  createLibraryDoc,
  endLibraryConfirmation,
  endLibraryEdit,
  getLibraryItem,
  libraryConfirmationAudience,
  libraryConfirmationCsvRows,
  libraryConfirmations,
  LibraryVersionMoved,
  listMyLibraryConfirmations,
  newId,
  purgeLibraryItems,
  queueLibraryConfirmations,
  remindLibraryConfirmation,
  requestLibraryConfirmation,
  restoreLibraryItems,
  saveLibraryBody,
  setCompanyFeature,
  setLibraryAccess,
  startLibraryEdit,
  trashLibraryItems,
  visibleLibraryConfirmationNotices,
  type Db,
  type UserRole,
} from "../src";
import { collectActions } from "../src/action-center";
import { library } from "../src/features/library";
import { testPrisma } from "./support/prisma";
import { hasTestDatabase } from "./support/database";

const rollback = new Error("rollback confirmation");
const time = (day = 10, seconds = 0) => new Date(Date.UTC(2027, 0, day, 0, 0, seconds));
const kind = "library_confirmation";
async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  await setCompanyFeature(db, "library", true, { actor: owner.email });
  const create = (role: UserRole = "employee") =>
    db.user.create({
      data: { id: newId(), role, email: newId() + "@example.invalid", acceptedAt: time() },
    });
  const staff = await create();
  const other = await create();
  const viewer = await create("viewer");
  const { id: itemId } = await createLibraryDoc(
    db,
    owner,
    { parentId: null, name: "架空の規程", template: "blank" },
    time(),
  );
  const detail = async () => (await getLibraryItem(db, owner, itemId))!;
  const versionId = (await detail()).versions[0]!.id;
  const ask = async (userIds?: string[], dueOn: "2027-01-20" | null = "2027-01-20") =>
    requestLibraryConfirmation(
      db,
      owner,
      {
        itemId,
        revision: (await detail()).revision,
        audience: userIds ? "selected" : "readers",
        userIds,
        dueOn,
      },
      time(),
    );
  const history = async () => (await libraryConfirmations(db, owner, itemId))!.requests!;
  const confirm = (id: string | null = versionId, now = time(11), seq?: number) =>
    confirmLibraryItem(db, staff, { itemId, versionId: id, seq }, now);
  const notices = () => visibleLibraryConfirmationNotices(db, staff.id, kind, [itemId]);
  const edit = async () => {
    await startLibraryEdit(db, owner, itemId, { key: "tab" }, time());
    await saveLibraryBody(
      db,
      owner,
      itemId,
      {
        key: "tab",
        seq: 0,
        body: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "追記" }] }],
        },
      },
      time(10, 1),
    );
  };
  return {
    db,
    owner,
    staff,
    other,
    viewer,
    create,
    itemId,
    detail,
    versionId,
    ask,
    history,
    confirm,
    notices,
    edit,
  };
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

describe.skipIf(!hasTestDatabase)("資料の確認", () => {
  it("対象を絞り、二重押しでも最初の日時を残す", () =>
    fixture(
      async ({ db, owner, staff, other, viewer, itemId, ask, history, confirm, versionId }) => {
        const people = (await libraryConfirmationAudience(db, owner, itemId))!.people;
        expect(people.map((p) => p.id)).not.toContain(owner.id);
        expect(people.map((p) => p.id)).not.toContain(viewer.id);
        expect(await libraryConfirmationAudience(db, staff, itemId)).toBeNull();
        for (const ids of [[], [staff.id, viewer.id], [owner.id]])
          await expect(ask(ids)).rejects.toThrow();
        const { id: requestId } = await ask([staff.id, other.id]);
        expect((await history())[0]!.pending).toHaveLength(2);
        expect(await listMyLibraryConfirmations(db, staff)).toMatchObject([
          { itemId, dueOn: "2027-01-20" },
        ]);
        const first = await confirm();
        expect(await confirmLibraryItem(db, staff, { itemId, versionId }, time(12))).toEqual(first);
        expect(await listMyLibraryConfirmations(db, staff)).toEqual([]);
        expect(await libraryConfirmations(db, staff, itemId)).toMatchObject({
          mine: { confirmed: { at: time(11), versionNo: 1 } },
          requests: null,
        });
        expect(await libraryConfirmationCsvRows(db, staff, { itemId, requestId })).toBeNull();
        expect(
          (await libraryConfirmationCsvRows(db, owner, { itemId, requestId }))!.rows,
        ).toMatchObject([
          { status: "確認済み", versionNo: 1 },
          { status: "未確認", versionNo: null },
        ]);
        expect((await history())[0]).toMatchObject({
          confirmed: [{ name: staff.email }],
          pending: [{ name: other.email }],
        });
      },
    ));

  it("新版で確認し、求め直した時点の未確認者を固定する", () =>
    fixture(async ({ db, owner, staff, other, itemId, ask, history, confirm, detail, edit }) => {
      const first = await ask([staff.id, other.id]);
      await edit();
      await expect(confirm(null, time(10, 2), 1)).rejects.toThrow(
        "編集が終わってから確認してください",
      );
      await endLibraryEdit(db, owner, itemId, { key: "tab" }, time(10, 2));
      await expect(confirm()).rejects.toBeInstanceOf(LibraryVersionMoved);
      expect((await history())[0]!.outdated).toBe(true);
      expect(await confirm((await detail()).versions[0]!.id)).toMatchObject({ versionNo: 2 });
      const second = await ask([staff.id]);
      await db.user.updateMany({
        where: { id: { in: [staff.id, other.id] } },
        data: { isActive: false },
      });
      expect(await history()).toMatchObject([
        { id: second.id, versionNo: 2, outdated: false, pending: [] },
        {
          id: first.id,
          versionNo: 1,
          endedAt: time(),
          confirmed: [{ name: staff.email, versionNo: 2 }],
          pending: [{ name: other.email }],
        },
      ]);
      await endLibraryConfirmation(db, owner, { itemId });
      expect((await history())[0]!.endedAt).toBeInstanceOf(Date);
    }));

  it("未確定の内容を見た後に保存が進んだら確認を受け付けない", () =>
    fixture(async ({ db, owner, staff, itemId, ask, confirm, edit }) => {
      await ask([staff.id]);
      await edit();
      const viewed = await db.libraryBody.findUniqueOrThrow({ where: { itemId } });
      await saveLibraryBody(
        db,
        owner,
        itemId,
        {
          key: "tab",
          seq: viewed.seq,
          body: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "さらに追記" }] }],
          },
        },
        time(10, 2),
      );
      const latest = await db.libraryBody.findUniqueOrThrow({ where: { itemId } });
      await expect(confirm(null, time(11), viewed.seq)).rejects.toBeInstanceOf(LibraryVersionMoved);
      expect(await confirm(null, time(11), latest.seq)).toMatchObject({ versionNo: 2 });
    }));

  it("編集中は依頼を止め、期限切れの編集内容を版にする", () =>
    fixture(async ({ db, owner, itemId, ask, staff, edit, history }) => {
      await edit();
      await expect(ask([staff.id])).rejects.toThrow("編集を終えてから求めてください");
      expect(await history()).toEqual([]);
      await requestLibraryConfirmation(
        db,
        owner,
        { itemId, revision: 0, audience: "selected", userIds: [staff.id], dueOn: null },
        time(10, 122),
      );
      expect((await history())[0]!.versionNo).toBe(2);
    }));

  it("未確定の内容を確認する時に版を作る", () =>
    fixture(async ({ ask, staff, edit, confirm, history }) => {
      await ask([staff.id]);
      await edit();
      expect(await confirm(null, time(11), 1)).toMatchObject({ versionNo: 2 });
      expect((await history())[0]).toMatchObject({ outdated: true, confirmed: [{ versionNo: 2 }] });
    }));

  it("全員の依頼に後から加わり、退職と権限喪失で外れる", () =>
    fixture(async ({ db, owner, staff, other, viewer, create, itemId, ask, history, notices }) => {
      await ask();
      const added = await create();
      expect((await history())[0]!.pending).toContainEqual({ name: added.email });
      expect((await history())[0]!.pending).not.toContainEqual({ name: viewer.email });
      expect((await history())[0]!.pending).not.toContainEqual({ name: owner.email });
      await db.employee.create({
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
          user: { connect: { id: other.id } },
        },
      });
      expect((await history())[0]!.pending).not.toContainEqual({ name: other.email });
      await setLibraryAccess(db, owner, {
        ids: [itemId],
        access: { read: "office", edit: "office", members: [] },
      });
      expect(await libraryConfirmations(db, staff, itemId)).toBeNull();
      expect(await notices()).toEqual([]);
      await expect(ask([staff.id])).rejects.toThrow();
    }));

  it("期限前後と知らせ直しを一度ずつ登録し、送信直前に再確認する", () =>
    fixture(async ({ db, owner, staff, other, itemId, ask, confirm, notices }) => {
      const { id } = await ask([staff.id, other.id]);
      const key = kind + ":" + id + ":" + staff.id;
      const keys = async () =>
        (
          await db.notification.findMany({
            where: { kind, resourceId: itemId, recipientId: staff.id },
          })
        )
          .map((n) => n.eventKey)
          .sort();
      expect(await keys()).toEqual([key]);
      expect(await notices()).toEqual([{ id: itemId, detail: "架空の規程　期限 2027-01-20" }]);
      await db.notification.updateMany({
        where: { eventKey: key },
        data: { deliveryId: "old", createdAt: time() },
      });
      expect(await remindLibraryConfirmation(db, owner, { itemId }, time(12))).toEqual({
        count: 2,
      });
      await expect(remindLibraryConfirmation(db, owner, { itemId }, time(12))).rejects.toThrow();
      for (const day of [18, 19, 19, 20, 21, 22]) await queueLibraryConfirmations(db, time(day));
      expect(await keys()).toEqual([
        key,
        key + ":after",
        key + ":again:2027-01-12",
        key + ":before",
      ]);
      await ask([staff.id]);
      expect(await visibleLibraryConfirmationNotices(db, staff.id, kind, [itemId], "old")).toEqual(
        [],
      );
      await confirm();
      expect(await notices()).toEqual([]);
    }));

  it("初めて知らせた日には、期限前の知らせを重ねない", () =>
    fixture(async ({ db, ask, create, itemId }) => {
      await ask();
      const late = await create();
      const where = { kind, resourceId: itemId, recipientId: late.id } as const;
      const run = async (day: number) => {
        await queueLibraryConfirmations(db, time(day));
        return db.notification.count({ where });
      };
      expect(await run(19)).toBe(1);
      await db.notification.updateMany({ where, data: { createdAt: time(19) } });
      expect(await run(19)).toBe(1);
      expect(await run(21)).toBe(2);
    }));

  it("ゴミ箱で止まり、戻すと再開し、完全な削除で終了する", () =>
    fixture(async ({ db, owner, staff, itemId, ask, notices }) => {
      const { id } = await ask([staff.id]);
      await trashLibraryItems(db, owner, [itemId]);
      expect(await notices()).toEqual([]);
      expect(await listMyLibraryConfirmations(db, staff)).toEqual([]);
      await restoreLibraryItems(db, owner, [itemId], {});
      expect(await notices()).toHaveLength(1);
      await trashLibraryItems(db, owner, [itemId]);
      await purgeLibraryItems(db, owner, [itemId]);
      expect(
        await db.libraryConfirmationRequest.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ endedById: owner.id, remaining: [] });
    }));

  it("管理者・経理だけに要対応を出し、期限がなければ依頼日だけを出す", () =>
    fixture(async ({ db, owner, staff, create, itemId, ask, confirm }) => {
      const accountant = await create("accountant");
      const actions = async (id: string) =>
        (await collectActions([library], db, "2027-01-11", { expenseApprovalActorId: id })).items;
      await ask([staff.id, accountant.id], null);
      expect(await actions(staff.id)).toEqual([]);
      expect(await actions(accountant.id)).toMatchObject([
        {
          category: "deadline",
          title: "資料の確認: 架空の規程",
          date: "2027-01-10",
          dueDate: null,
          href: "/library/" + itemId,
          label: "資料を開く",
        },
      ]);
      await confirm();
      await requestLibraryConfirmation(
        db,
        accountant,
        { itemId, revision: 0, audience: "selected", userIds: [owner.id], dueOn: "2027-01-20" },
        time(),
      );
      expect(await actions(owner.id)).toMatchObject([{ dueDate: "2027-01-20" }]);
      expect(await actions(accountant.id)).toEqual([]);
    }));

  it("同時に求めても有効な依頼は一つだけ", async () => {
    const db = testPrisma();
    const { ask, staff, itemId } = await setup(db);
    await Promise.all([ask([staff.id]), ask([staff.id])]);
    expect(await db.libraryConfirmationRequest.count({ where: { itemId, endedAt: null } })).toBe(1);
    const active = await db.libraryConfirmationRequest.findFirstOrThrow({
      where: { itemId, endedAt: null },
    });
    await expect(
      db.libraryConfirmationRequest.create({
        data: {
          id: newId(),
          itemId,
          versionId: active.versionId,
          createdById: active.createdById,
          audience: "readers",
        },
      }),
    ).rejects.toThrow();
  });

  it("確認記録の更新と削除をDBで拒む", async () => {
    const db = testPrisma();
    const { ask, staff, confirm } = await setup(db);
    const { id: requestId } = await ask([staff.id]);
    await confirm();
    const where = { requestId, userId: staff.id };
    await expect(
      db.libraryConfirmation.updateMany({ where, data: { confirmedAt: time(12) } }),
    ).rejects.toThrow("append-only");
    await expect(db.libraryConfirmation.deleteMany({ where })).rejects.toThrow("append-only");
  });
});
