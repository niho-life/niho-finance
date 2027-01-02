// Requires features: customers
import { describe, expect, it } from "vitest";
import {
  BACKUP_TABLES,
  importCustomers,
  previewCustomerImport,
  undoCustomerImport,
  previewUndoCustomerImport,
  customerExport,
  listCustomerImports,
  changeDealStage,
  countOpenFeatureWork,
  createCustomer,
  createCustomerContact,
  createCustomerTask,
  createDeal,
  createDealStage,
  createUser,
  deleteCustomer,
  deleteCustomerContact,
  deleteCustomerRecord,
  deleteCustomerTask,
  deleteDeal,
  featureBackupDenial,
  findDuplicateCustomers,
  getCustomer,
  listCustomerHandlers,
  listCustomerHistory,
  listCustomers,
  listDealCustomers,
  listDeletedCustomers,
  listDeletedDeals,
  hasNextCustomerTask,
  listCustomerTasks,
  listDealStages,
  listDeals,
  loadActionCenter,
  newId,
  restoreCustomer,
  restoreDeal,
  saveCustomerRecord,
  setCompanyFeature,
  setDealStageActive,
  updateCustomer,
  updateCustomerContact,
  updateCustomerRecord,
  updateUser,
} from "../src";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const owner = { actor: "owner@example.com" };
const customer = { kind: "company", name: "架空顧客Ａ", phone: "０３-１２３４-５６７８" };
const revision = (row: { id: string; revision: number }) => ({
  id: row.id,
  expectedRevision: row.revision,
});
const rollback = new Error("rollback test data");

async function withCustomers(test: (tx: Tx, userId: string) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await setCompanyFeature(tx, "customers", true, owner);
        const user = await tx.user.findUniqueOrThrow({ where: { email: owner.actor } });
        await test(tx, user.id);
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("顧客・案件", () => {
  it("記録・次の予定・フェーズ・完了を同時に保存し、最後の失敗で全て戻す", async () => {
    const db = testPrisma();
    const previous = await db.company.findFirstOrThrow();
    const { id } = await db.user.findUniqueOrThrow({ where: { email: owner.actor } });
    await setCompanyFeature(db, "customers", true, owner);
    const row = await createCustomer(db, { ...customer, name: newId() }, owner);
    try {
      const stages = await listDealStages(db);
      const deal = await createDeal(db, row.id, { title: "架空案件" }, owner);
      const task = { assigneeId: id, content: "次の電話", dueOn: "2027-01-01", dealId: deal.id };
      const first = await createCustomerTask(db, row.id, task, owner);
      const input = {
        customerId: row.id,
        content: "応対",
        dealId: deal.id,
        nextTask: task,
        stageChange: { stageId: stages.find((s) => s.kind === "won")!.id, expectedRevision: 1 },
        completeTask: { id: first.id, expectedRevision: 2 },
      };
      const logs = () =>
        db.auditLog.count({
          where: { entity: { in: ["customer_task", "deal", "customer_record"] } },
        });
      const before = await logs();
      await expect(saveCustomerRecord(db, input, owner)).rejects.toThrow("読み込み直し");
      expect(await db.customerRecord.count({ where: { customerId: row.id } })).toBe(0);
      expect(await db.customerTask.count({ where: { customerId: row.id } })).toBe(1);
      expect(await db.dealStageChange.count({ where: { dealId: deal.id } })).toBe(1);
      expect(await db.deal.findUnique({ where: { id: deal.id } })).toMatchObject({
        revision: 1,
        stageId: deal.stageId,
      });
      expect(await logs()).toBe(before);
      await saveCustomerRecord(db, { ...input, completeTask: revision(first) }, owner);
      expect(await db.customerRecord.count({ where: { customerId: row.id } })).toBe(1);
      expect(await db.customerTask.count({ where: { customerId: row.id, doneAt: null } })).toBe(1);
      expect(await db.customerTask.findUnique({ where: { id: first.id } })).toMatchObject({
        doneById: id,
      });
      expect(await db.dealStageChange.count({ where: { dealId: deal.id } })).toBe(2);
      expect(await db.deal.findUnique({ where: { id: deal.id } })).toMatchObject({
        revision: 2,
        stageId: input.stageChange.stageId,
      });
    } finally {
      await deleteCustomer(db, revision(row), owner);
      await setCompanyFeature(db, "customers", previous.customersEnabled, owner);
    }
  });

  it("利用者の権限と版を検査し、本人と管理者だけが記録を直せる", () =>
    withCustomers(async (tx) => {
      const user = await createUser(
        tx,
        { email: "accountant603@example.com", role: "accountant" },
        owner,
      );
      const options = { actor: user.email };
      await expect(createCustomer(tx, customer, options)).rejects.toThrow("権限");
      await updateUser(tx, { id: user.id, customerAccess: true }, owner);
      const row = await createCustomer(
        tx,
        { ...customer, firstRecord: { content: "最初の記録" } },
        options,
      );
      const record = await tx.customerRecord.findFirstOrThrow({ where: { customerId: row.id } });
      const other = await createUser(
        tx,
        { email: "other603@example.com", role: "accountant", customerAccess: true },
        owner,
      );
      const edit = { ...revision(record), content: "訂正" };
      await expect(updateCustomerRecord(tx, edit, { actor: other.email })).rejects.toThrow(
        "管理者",
      );
      await expect(deleteCustomerRecord(tx, edit, { actor: other.email })).rejects.toThrow(
        "管理者",
      );
      const changed = await updateCustomerRecord(tx, edit, owner);
      expect(
        await tx.customerRecordVersion.findFirst({ where: { recordId: record.id } }),
      ).toMatchObject({ content: "最初の記録" });
      await expect(updateCustomerRecord(tx, edit, options)).rejects.toThrow("読み込み直し");
      await deleteCustomerRecord(tx, revision(changed), options);
      await updateCustomer(tx, { ...customer, ...revision(row), memo: "追記" }, options);
      await expect(updateCustomer(tx, { ...customer, ...revision(row) }, options)).rejects.toThrow(
        "読み込み直し",
      );
      await expect(
        deleteCustomer(tx, { id: row.id, expectedRevision: 2 }, options),
      ).rejects.toThrow("管理者");
      await updateUser(tx, { id: user.id, role: "viewer", customerAccess: true }, owner);
      expect(await tx.user.findUnique({ where: { id: user.id } })).toMatchObject({
        customerAccess: false,
      });
      await expect(createCustomer(tx, customer, options)).rejects.toThrow("権限");
      await setCompanyFeature(tx, "customers", false, owner);
      await expect(createCustomer(tx, customer, owner)).rejects.toThrow("オン");
    }));

  it("顧客・連絡先・記録を検索し、監査に内容を残さない", () =>
    withCustomers(async (tx, userId) => {
      const row = await createCustomer(
        tx,
        { ...customer, nameKana: "かくう", firstRecord: { content: "秘密の相談％_Ａ" } },
        owner,
      );
      const contact = await createCustomerContact(
        tx,
        row.id,
        { name: "架空担当", mobile: "090-1111-2222", email: "example@example.com" },
        owner,
      );
      const matches = async (q: string) =>
        (await listCustomers(tx, { q, assigneeId: userId })).rows.some(
          (item) => item.id === row.id,
        );
      for (const q of [
        "カクウ",
        "かくう",
        "ｶｸｳ",
        "架空顧客a",
        "03-1234",
        "0901111",
        "架空担当",
        "相談%_a",
      ])
        expect(await matches(q), q).toBe(true);
      for (const q of ["相談%a", "相談_a", "架空%", "架空_担当"])
        expect(await matches(q), q).toBe(false);
      expect(await findDuplicateCustomers(tx, { phone: "09011112222" })).toContainEqual({
        id: row.id,
        name: row.name,
      });
      expect(await findDuplicateCustomers(tx, { email: "EXAMPLE@example.com" })).toContainEqual({
        id: row.id,
        name: row.name,
      });
      await updateCustomerContact(tx, row.id, contact.id, { name: "架空変更" }, owner);
      expect(await matches("架空担当")).toBe(false);
      expect(await matches("架空変更")).toBe(true);
      await deleteCustomerContact(tx, row.id, contact.id, owner);
      expect(await matches("架空変更")).toBe(false);
      const record = await tx.customerRecord.findFirstOrThrow({ where: { customerId: row.id } });
      await deleteCustomerRecord(tx, revision(record), owner);
      expect(await matches("秘密の相談")).toBe(false);
      const deal = await createDeal(tx, row.id, { title: "架空件名", memo: "架空メモ" }, owner);
      await createCustomerTask(
        tx,
        row.id,
        { content: "架空予定", assigneeId: userId, dueOn: "2027-01-01" },
        owner,
      );
      const lost = (await listDealStages(tx)).find((stage) => stage.kind === "lost")!;
      await changeDealStage(
        tx,
        { ...revision(deal), stageId: lost.id, lossNote: "架空補足" },
        owner,
      );
      const logs = await tx.auditLog.findMany({
        where: {
          entity: {
            in: [
              "customer",
              "customer_contact",
              "customer_record",
              "customer_task",
              "deal",
              "deal_stage",
              "deal_stage_change",
              "customer_record_version",
            ],
          },
        },
      });
      expect(logs.length).toBeGreaterThan(0);
      for (const log of logs) {
        expect(JSON.stringify(log)).not.toMatch(
          /架空顧客|架空担当|架空変更|架空件名|架空メモ|架空予定|架空補足|0312345678|１２３４|1111-2222|秘密の相談|example@example.com/,
        );
        expect(log.reason).toBeNull();
      }
    }));

  it("予定のない案件は全員の未完了の予定を見て判定する", () =>
    withCustomers(async (tx, userId) => {
      const row = await createCustomer(tx, customer, owner);
      const first = await createDeal(
        tx,
        row.id,
        { title: "案件1", assigneeId: userId, amount: "100" },
        owner,
      );
      const second = await createDeal(tx, row.id, { title: "案件2", assigneeId: userId }, owner);
      const task = { content: "連絡", assigneeId: userId, dueOn: "2027-01-01" };
      const missing = async () =>
        (await listCustomerTasks(tx, userId)).withoutTasks.map((d) => d.id);
      expect(await missing()).toEqual(expect.arrayContaining([first.id, second.id]));
      await createCustomerTask(tx, row.id, { ...task, dealId: first.id }, owner);
      expect(await missing()).not.toContain(first.id);
      expect(await missing()).toContain(second.id);
      const common = await createCustomerTask(tx, row.id, task, owner);
      expect(await missing()).not.toContain(second.id);
      const actions = await loadActionCenter(tx, "2027-01-01", {
        customerActorId: userId,
        commentRole: "owner",
      });
      expect(actions.items).toContainEqual(
        expect.objectContaining({ href: `/customers/${row.id}?task=${common.id}` }),
      );
      await setCompanyFeature(tx, "customers", false, owner);
      const off = await loadActionCenter(tx, "2027-01-01", {
        customerActorId: userId,
        commentRole: "owner",
      });
      expect(off.items.some((item) => item.href?.startsWith("/customers/"))).toBe(false);
      await setCompanyFeature(tx, "customers", true, owner);
      await deleteCustomerTask(tx, revision(common), owner);
      expect(await missing()).toContain(second.id);
      const list = await listCustomers(tx, { q: customer.name });
      expect(list.rows.find((item) => item.id === row.id)).toMatchObject({
        count: 2,
        totalAmount: 100n,
        unknownCount: 1,
      });
      expect((await listDeals(tx)).find((group) => group.stage.id === first.stageId)).toMatchObject(
        { count: 2, totalAmount: 100n, unknownCount: 1 },
      );
      const work = await countOpenFeatureWork(tx);
      const removed = await deleteCustomer(tx, revision(row), owner);
      expect(await getCustomer(tx, row.id)).toBeNull();
      expect((await countOpenFeatureWork(tx)).customers).toBe(work.customers - 3);
      await restoreCustomer(tx, revision(removed), owner);
      expect(await missing()).toContain(second.id);
    }));

  it("初期フェーズを保ち、使用中・最後の進行中・固定のフェーズを守る", () =>
    withCustomers(async (tx) => {
      const stages = await listDealStages(tx);
      expect(stages.map((s) => s.name)).toEqual([
        "問い合わせ",
        "面談",
        "見積提出",
        "受注",
        "失注",
        "保留",
      ]);
      await expect(createDealStage(tx, "面談", owner)).rejects.toThrow("同じ名前");
      const row = await createCustomer(tx, customer, owner);
      const deal = await createDeal(tx, row.id, { title: "案件" }, owner);
      const stop = (id: string) => setDealStageActive(tx, id, false, owner);
      await expect(stop(deal.stageId)).rejects.toThrow("案件");
      for (const stage of stages.filter((s) => s.kind !== "open"))
        await expect(stop(stage.id)).rejects.toThrow("停止");
      const lost = await changeDealStage(
        tx,
        {
          ...revision(deal),
          stageId: stages.find((s) => s.kind === "lost")!.id,
          lossReason: "price",
          lossNote: "補足",
        },
        owner,
      );
      expect(lost.closedOn).toBeInstanceOf(Date);
      expect(
        await changeDealStage(tx, { ...lost, ...revision(lost), closedOn: null }, owner),
      ).toEqual(lost);
      const hold = await changeDealStage(
        tx,
        { ...revision(lost), stageId: stages.find((s) => s.kind === "hold")!.id },
        owner,
      );
      expect(hold).toMatchObject({ closedOn: null, lossReason: null, lossNote: null });
      for (const stage of stages.filter((s) => s.kind === "open" && s.id !== deal.stageId))
        await stop(stage.id);
      await expect(stop(deal.stageId)).rejects.toThrow("1つ以上");
      await setCompanyFeature(tx, "customers", false, owner);
      await setCompanyFeature(tx, "customers", true, owner);
      expect(await tx.dealStage.count()).toBe(stages.length);
    }));

  it("同じ日時の履歴を重複なく続きから読む", () =>
    withCustomers(async (tx, userId) => {
      const row = await createCustomer(tx, customer, owner);
      const deal = await createDeal(tx, row.id, { title: "案件" }, owner);
      const at = new Date("2026-12-01T00:00:00Z");
      const records = Array.from({ length: 101 }, () => ({
        id: newId(),
        customerId: row.id,
        dealId: deal.id,
        occurredAt: at,
        kind: "memo" as const,
        content: "記録",
        searchText: "記録",
        createdById: userId,
      }));
      await tx.customerRecord.createMany({ data: records });
      const first = await listCustomerHistory(tx, row.id, { dealId: deal.id, kind: "record" });
      const second = await listCustomerHistory(tx, row.id, {
        dealId: deal.id,
        kind: "record",
        cursor: first.nextCursor!,
      });
      const third = await listCustomerHistory(tx, row.id, {
        dealId: deal.id,
        kind: "record",
        cursor: second.nextCursor!,
      });
      expect([first.rows.length, second.rows.length, third.rows.length]).toEqual([50, 50, 1]);
      expect([...first.rows, ...second.rows, ...third.rows].map((item) => item.id)).toEqual(
        records.map((r) => r.id).reverse(),
      );
      expect(third.nextCursor).toBeNull();
      expect((await listCustomerHistory(tx, row.id, { kind: "change" })).rows).toHaveLength(1);
    }));

  it("受注・失注の日と理由を後から直せて、フェーズの変化は増やさない", () =>
    withCustomers(async (tx) => {
      const stages = await listDealStages(tx);
      const of = (kind: string) => stages.filter((stage) => stage.kind === kind);
      const row = await createCustomer(tx, customer, owner);
      const deal = await createDeal(
        tx,
        row.id,
        { title: "案件", stageId: of("open")[2]!.id, expectedOn: "2026-12-15" },
        owner,
      );
      expect(deal.stageId).toBe(of("open")[2]!.id);
      await expect(
        createDeal(tx, row.id, { title: "案件", stageId: of("won")[0]!.id }, owner),
      ).rejects.toThrow("フェーズ");
      const stageId = of("lost")[0]!.id;
      expect(() =>
        changeDealStage(tx, { ...revision(deal), stageId, closedOn: "2999-01-01" }, owner),
      ).toThrow("今日以前");
      const lost = await changeDealStage(
        tx,
        { ...revision(deal), stageId, closedOn: "2026-12-01" },
        owner,
      );
      const fixed = await changeDealStage(
        tx,
        { ...revision(lost), stageId, lossReason: "timing" },
        owner,
      );
      expect(fixed).toMatchObject({ lossReason: "timing", closedOn: lost.closedOn, revision: 3 });
      expect(await tx.dealStageChange.count({ where: { dealId: deal.id } })).toBe(2);
      const earlier = await createDeal(
        tx,
        row.id,
        { title: "先の案件", expectedOn: "2026-12-10" },
        owner,
      );
      await changeDealStage(tx, { ...revision(earlier), stageId, closedOn: "2026-12-01" }, owner);
      const board = (filters: object) => listDeals(tx, { kind: "lost", ...filters });
      const ordered = (await board({ closedMonth: "2026-12", limit: 1000 }))[0]!.deals.filter(
        (d) => d.customerId === row.id,
      );
      expect(ordered.map((d) => d.id)).toEqual([earlier.id, deal.id]);
      expect((await board({ closedMonth: "2026-12" }))[0]!.deals.map((d) => d.id)).toContain(
        deal.id,
      );
      expect((await board({ closedMonth: "2026-11" }))[0]!.deals.map((d) => d.id)).not.toContain(
        deal.id,
      );
      const cut = (await board({ limit: 0 }))[0]!;
      expect([cut.deals.length, cut.count > 0]).toEqual([0, true]);
    }));

  it("消した案件の予定を隠し、顧客の予定は案件の札にも出す", () =>
    withCustomers(async (tx, userId) => {
      const row = await createCustomer(tx, customer, owner);
      const deal = await createDeal(tx, row.id, { title: "案件", assigneeId: userId }, owner);
      const task = { content: "連絡", assigneeId: userId, dueOn: "2027-01-05" };
      const own = await createCustomerTask(tx, row.id, { ...task, dealId: deal.id }, owner);
      const shared = await createCustomerTask(tx, row.id, { ...task, dueOn: "2027-01-03" }, owner);
      const card = async () =>
        (await listDeals(tx)).flatMap((group) => group.deals).find((d) => d.id === deal.id);
      expect((await card())!.nextTask!.id).toBe(shared.id);
      const tasks = async () => (await getCustomer(tx, row.id))!.tasks.map((t) => t.id);
      expect(await hasNextCustomerTask(tx, row.id, deal.id)).toBe(true);
      const removed = await deleteDeal(tx, revision(deal), owner);
      expect(await listDeletedDeals(tx, row.id)).toEqual([
        { id: removed.id, title: removed.title, revision: removed.revision },
      ]);
      expect(await hasNextCustomerTask(tx, row.id, null)).toBe(true);
      expect(await tasks()).toEqual([shared.id]);
      expect((await listCustomerHistory(tx, row.id, { kind: "change" })).rows).toEqual([]);
      await restoreDeal(tx, revision(removed), owner);
      expect(await tasks()).toEqual([shared.id, own.id]);
      expect(await listDeletedDeals(tx, row.id)).toEqual([]);
      const deleted = await deleteCustomer(tx, revision(row), owner);
      expect(await listDeletedCustomers(tx)).toContainEqual({
        id: row.id,
        name: row.name,
        revision: deleted.revision,
      });
      expect((await listDealCustomers(tx)).rows).not.toContainEqual({ id: row.id, name: row.name });
      expect(await hasNextCustomerTask(tx, row.id, null)).toBe(false);
      await restoreCustomer(tx, revision(deleted), owner);
      expect((await listDealCustomers(tx)).rows).toContainEqual({ id: row.id, name: row.name });
    }));

  it("変わらない保存は何も残さず、担当は顧客を扱う人だけにする", () =>
    withCustomers(async (tx) => {
      const user = await createUser(
        tx,
        { email: "handler603@example.com", role: "accountant", customerAccess: true },
        owner,
      );
      const values = { ...customer, assigneeId: user.id };
      const row = await createCustomer(
        tx,
        { ...values, phone: "03ー1234−5678", firstRecord: { content: "内容" } },
        owner,
      );
      expect(await findDuplicateCustomers(tx, { phone: "03-1234-5678" })).toContainEqual({
        id: row.id,
        name: row.name,
      });
      expect(await findDuplicateCustomers(tx, { phone: "1234-5678" })).toEqual([]);
      const logs = () => tx.auditLog.count();
      const before = await logs();
      const same = await updateCustomer(tx, { ...row, ...revision(row) }, owner);
      const record = await tx.customerRecord.findFirstOrThrow({ where: { customerId: row.id } });
      await updateCustomerRecord(tx, { ...record, ...revision(record) }, owner);
      expect(same.revision).toBe(1);
      expect(await tx.customerRecordVersion.count({ where: { recordId: record.id } })).toBe(0);
      expect(await logs()).toBe(before);
      await updateUser(tx, { id: user.id, customerAccess: false }, owner);
      const kept = await updateCustomer(tx, { ...row, ...revision(row), memo: "追記" }, owner);
      expect(kept.assigneeId).toBe(user.id);
      await expect(createCustomer(tx, values, owner)).rejects.toThrow("担当");
      expect((await listCustomerHandlers(tx)).map((item) => item.id)).not.toContain(user.id);
    }));

  it("顧客の登録があれば、機能が切でも、顧客を扱わない人に控えを渡さない", () =>
    withCustomers(async (tx) => {
      const accountant = { role: "accountant", payrollAccess: true } as const;
      await tx.customer.updateMany({ data: { deletedAt: new Date() } });
      const before = await tx.customer.count();
      if (!before) expect(await featureBackupDenial(tx, accountant)).toBeNull();
      await createCustomer(tx, { ...customer, name: newId() }, owner);
      await setCompanyFeature(tx, "customers", false, owner);
      expect(await featureBackupDenial(tx, accountant)).toContain("顧客を扱う権限");
      expect(await featureBackupDenial(tx, { ...accountant, customerAccess: true })).toBeNull();
      expect(await featureBackupDenial(tx, { role: "owner" })).toBeNull();
    }));
  it("完了の後の予定の有無は、案件を選んでいない予定も数え、案件の候補は言葉で絞る", () =>
    withCustomers(async (tx, userId) => {
      const name = newId();
      const row = await createCustomer(tx, { ...customer, name }, owner);
      const deal = await createDeal(tx, row.id, { title: "架空の案件" }, owner);
      expect(await hasNextCustomerTask(tx, row.id, deal.id)).toBe(false);
      await createCustomerTask(
        tx,
        row.id,
        { content: "連絡", dueOn: "2027-01-10", assigneeId: userId },
        owner,
      );
      expect(await hasNextCustomerTask(tx, row.id, deal.id)).toBe(true);
      expect(await listDealCustomers(tx, name.toLowerCase())).toEqual({
        rows: [{ id: row.id, name }],
        more: false,
      });
    }));
  it("取り込み、追記と再取り込み、監査と取り消し", () =>
    withCustomers(async (tx) => {
      const existing = await createCustomer(
        tx,
        { ...customer, name: "架空既存", memo: "元の値" },
        owner,
      );
      const contact = await createCustomerContact(tx, existing.id, { name: "例" }, owner);
      const input = {
        fileName: "架空名簿.csv",
        table: [
          ["会社名", "氏名", "電話", "連絡先のメール", "メモ", "住所", "対応日", "内容"],
          [
            "架空既存",
            "例",
            "03-0000-0000",
            "a@example.com",
            "上書き",
            "架空住所",
            "2025/1/1",
            "架空相談",
          ],
          ["株式会社架空新規", "例一", "", "", "", "", "", ""],
          ["㈱架空新規", "例二", "", "", "", "", "", "架空記録"],
          ["", "", "", "", "", "", "", "欠落"],
        ],
      };
      const before = await previewCustomerImport(tx, input);
      expect(before.rows.map((r) => r.relation)).toEqual(["一致", "新規", "新規", "取り込めない"]);
      const result = await importCustomers(tx, { ...input, token: before.token }, owner);
      expect(result).toMatchObject({ added: 1, appended: 1, skipped: 1 });
      expect((await listCustomers(tx, { importId: result.id })).total).toBe(2);
      expect((await listCustomerImports(tx))[0]?.id).toBe(result.id);
      const after = await getCustomer(tx, existing.id);
      expect(after).toMatchObject({
        phone: existing.phone,
        memo: "元の値",
        address: "架空住所",
        contacts: [{ id: contact.id, email: "a@example.com", revision: 2 }],
      });
      expect(
        await tx.customerRecord.findFirst({ where: { customerId: existing.id } }),
      ).toMatchObject({ occurredAt: new Date("2024-12-31T15:00:00Z") });
      await expect(importCustomers(tx, { ...input, token: before.token }, owner)).rejects.toThrow(
        "更新",
      );
      const again = await previewCustomerImport(tx, input);
      expect(again.rows.slice(0, 3).every((r) => r.relation === "変更なし")).toBe(true);
      await expect(importCustomers(tx, { ...input, token: again.token }, owner)).rejects.toThrow(
        "ありません",
      );
      const logs = await tx.auditLog.findMany({
        where: { entityId: { in: [result.id, existing.id, contact.id] } },
      });
      expect(JSON.stringify(logs)).not.toMatch(/架空名簿|架空既存|架空住所|a@example.com|元の値/);
      expect((await customerExport(tx, "customers")).csv).toContain("架空新規");
      expect((await customerExport(tx, "records")).csv).toContain("架空相談");
      expect(await previewUndoCustomerImport(tx, result.id)).toEqual({ removed: 1, kept: 0 });
      await undoCustomerImport(tx, result.id, owner);
      expect(await getCustomer(tx, existing.id)).toMatchObject({
        address: null,
        contacts: [{ email: null }],
      });
      expect(
        await tx.customerRecord.count({ where: { importId: result.id, deletedAt: null } }),
      ).toBe(0);
      expect((await listDeletedCustomers(tx)).some((r) => r.name.includes("架空新規"))).toBe(false);
      await expect(undoCustomerImport(tx, result.id, owner)).rejects.toThrow("取り消し済み");
    }));
  it("1 人 1 行の表で、会社と違う電話を連絡先に入れ、使わない値を示す", () =>
    withCustomers(async (tx) => {
      const existing = await createCustomer(
        tx,
        { kind: "company", name: "架空既存", phone: "03-0000-0001", memo: "元のメモ" },
        owner,
      );
      const input = {
        table: [
          ["会社名", "氏名", "電話", "メモ", "住所"],
          ["架空新規", "例一", "03-0000-0010", "一", "架空町 1"],
          ["架空新規", "例二", "03-0000-0020", "二", "架空町 2"],
          ["架空既存", "例三", "0300000001", "三", ""],
          ["架空既存", "例四", "03-0000-0040", "", ""],
        ],
      };
      const { rows, token } = await previewCustomerImport(tx, input);
      expect(rows.map((r) => r.unused)).toEqual([[], ["住所"], ["メモ"], []]);
      const { id } = await importCustomers(tx, { ...input, token }, owner);
      const added = await tx.customer.findFirstOrThrow({
        where: { importId: id },
        include: { contacts: { orderBy: { name: "asc" } } },
      });
      expect(added).toMatchObject({
        phone: "03-0000-0010",
        memo: "一\n二",
        address: "架空町 1",
        contacts: [{ phone: null }, { phone: "03-0000-0020" }],
      });
      expect(await getCustomer(tx, existing.id)).toMatchObject({
        phone: "03-0000-0001",
        memo: "元のメモ",
        contacts: [
          { name: "例三", phone: null },
          { name: "例四", phone: "03-0000-0040" },
        ],
      });
      const again = await previewCustomerImport(tx, input);
      expect(again.rows.map((r) => r.relation)).toEqual(Array(4).fill("変更なし"));
      expect(again.rows[1]?.unused).toEqual(["住所"]);
    }));
  it("要確認の選択と権限を検査し、後から変更した欄を残す", () =>
    withCustomers(async (tx) => {
      const current = await createCustomer(tx, { kind: "person", name: "架空個人" }, owner);
      const input = {
        table: [
          ["氏名", "メール"],
          ["架空個人", "a@example.com"],
        ],
      };
      const { token, rows } = await previewCustomerImport(tx, input);
      expect(rows[0]).toMatchObject({ relation: "要確認", clues: ["名前"] });
      await createCustomer(
        tx,
        { kind: "person", name: "架空 本人", email: "same@example.com" },
        owner,
      );
      const same = await previewCustomerImport(tx, {
        table: [
          ["氏名", "メール"],
          ["架空本人", "Same@example.com"],
          ["架空別人", "same@example.com"],
        ],
      });
      expect(same.rows).toMatchObject([
        { relation: "変更なし", clues: ["名前", "メール"] },
        { relation: "要確認", clues: ["メール"] },
      ]);
      const other = { actor: "other604@example.com" };
      await createUser(tx, { email: other.actor, role: "accountant", customerAccess: true }, owner);
      await expect(
        importCustomers(tx, { ...input, token, choices: { 3: "append" } }, owner),
      ).rejects.toThrow("選び直し");
      await expect(
        importCustomers(tx, { ...input, token, choices: { 2: "skip" } }, owner),
      ).rejects.toThrow("ありません");
      const result = await importCustomers(
        tx,
        { ...input, token, choices: { 2: "append" } },
        owner,
      );
      await expect(undoCustomerImport(tx, result.id, other)).rejects.toThrow("本人");
      const updated = await getCustomer(tx, current.id);
      await updateCustomer(
        tx,
        { ...updated, ...revision(updated!), email: "b@example.com" },
        owner,
      );
      await undoCustomerImport(tx, result.id, owner);
      expect((await getCustomer(tx, current.id))?.email).toBe("b@example.com");
      await updateUser(
        tx,
        {
          id: (await tx.user.findUniqueOrThrow({ where: { email: other.actor } })).id,
          customerAccess: false,
        },
        owner,
      );
      await expect(importCustomers(tx, { ...input, token }, other)).rejects.toThrow("権限");
    }));
  it("記録・変更・案件が付いた顧客を残す", () =>
    withCustomers(async (tx) => {
      const input = {
        table: [
          ["会社名", "担当者"],
          ["架空一", "例一"],
          ["架空二", "例二"],
          ["架空三", "例三"],
          ["架空四", "例四"],
        ],
      };
      const { token } = await previewCustomerImport(tx, input);
      const result = await importCustomers(tx, { ...input, token }, owner);
      const [a, b, c] = await tx.customer.findMany({
        where: { importId: result.id },
        orderBy: { id: "asc" },
      });
      await saveCustomerRecord(tx, { customerId: a!.id, content: "追記" }, owner);
      await updateCustomer(tx, { ...b, ...revision(b!), memo: "変更" }, owner);
      await createDeal(tx, c!.id, { title: "架空案件" }, owner);
      expect((await customerExport(tx, "deals")).csv).toContain("架空案件");
      expect(await previewUndoCustomerImport(tx, result.id)).toEqual({ removed: 1, kept: 3 });
      await undoCustomerImport(tx, result.id, owner);
      expect(
        await tx.customerContact.count({ where: { importId: result.id, deletedAt: null } }),
      ).toBe(3);
    }));
  it("同じ内容が続く長いメモの分割と再取り込み", () =>
    withCustomers(async (tx) => {
      const input = {
        table: [
          ["会社名", "メモ"],
          ["架空長文", "例".repeat(12000)],
        ],
      };
      const { token } = await previewCustomerImport(tx, input);
      const result = await importCustomers(tx, { ...input, token }, owner);
      expect(await tx.customerRecord.count({ where: { importId: result.id } })).toBe(2);
      expect((await previewCustomerImport(tx, input)).rows[0]?.relation).toBe("変更なし");
    }));
  it("控えに10表を含める", () => {
    expect(BACKUP_TABLES.map(({ table }) => table)).toEqual(
      expect.arrayContaining([
        "customer_import",
        "customer_import_fill",
        "customer",
        "customer_contact",
        "customer_record",
        "customer_record_version",
        "customer_task",
        "deal",
        "deal_stage",
        "deal_stage_change",
      ]),
    );
  });
});
