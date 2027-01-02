// Requires features: contracts
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  countContractReviews,
  contractExport,
  decideContract,
  getContract,
  hasAssignedContracts,
  listContracts,
  loadContractDocument,
  newId,
  queueContractDeadlines,
  registerDocument,
  removeContract,
  restoreContract,
  saveContract,
  setCompanyFeature,
  discardStagedDocument,
  visibleContractNotices,
  voidDocument,
  type Db,
  type ExpenseReportActor,
  type ContractInput,
} from "../src";
import { ACTION_EVIDENCE_WHERE, DOCUMENT_INBOX_WHERE } from "../src/documents";
import { contracts } from "../src/features/contracts";
import { testPrisma } from "./support/prisma";
import { hasTestDatabase } from "./support/database";

const rollback = new Error("rollback contracts");

const today = "2027-01-01";

async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  const options = { actor: owner.email };
  await setCompanyFeature(db, "contracts", true, options);
  const create = (role: ExpenseReportActor["role"]) =>
    db.user.create({ data: { role, id: newId(), email: newId() + "@example.invalid" } });
  const accountant = await create("accountant");
  const staff = await create("employee");
  const other = await create("employee");
  const viewer = await create("viewer");
  const input: ContractInput = {
    title: "架空の契約",
    counterparty: "架空の相手",
    kind: "nda",
    renewal: "auto",
    renewMonths: 12,
    endsOn: "2027-01-31",
    assigneeId: staff.id,
    amount: 1200n,
    amountUnit: "month",
    agreedOn: "2026-02-01",
  };
  const makeDocument = async (staged = false) =>
    (
      await registerDocument(
        db,
        {
          storageKey: newId(),
          sha256: Buffer.from(newId()).toString("hex").padEnd(64, "0"),
          mime: "application/pdf",
          byteSize: 12,
          originalName: "架空.pdf",
          source: "upload",
        },
        staged ? { ...options, staging: "staged" } : options,
      )
    ).document.id;
  const documentId = await makeDocument();
  const saved = await saveContract(db, null, input, owner, { documentIds: [documentId], today });
  return {
    db,
    owner,
    options,
    accountant,
    staff,
    other,
    viewer,
    input,
    saved,
    documentId,
    makeDocument,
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

describe.skipIf(!hasTestDatabase)("契約書", () => {
  afterEach(() => vi.useRealTimers());
  it("管理者・経理・担当・ほかの利用者の一覧、詳細、ファイル、登録、変更、確認、削除、復元、CSV", () =>
    fixture(async ({ db, owner, accountant, staff, other, viewer, input, saved, documentId }) => {
      const { id, revision } = saved;
      expect(await hasAssignedContracts(db, staff.id)).toBe(true);
      for (const actor of [owner, accountant, staff, other, viewer]) {
        const edit = actor === owner || actor === accountant;
        const visible = edit || actor === staff;
        const detail = await getContract(db, id, actor, today);
        expect((await listContracts(db, actor, {}, today)).some((r) => r.id === id)).toBe(visible);
        expect(Boolean(await loadContractDocument(db, id, documentId, actor))).toBe(visible);
        expect(Boolean(await contractExport(db, actor, {}, today))).toBe(edit);
        if (visible)
          expect(detail?.can).toEqual({
            edit,
            decide: true,
            remove: actor === owner,
            restore: false,
          });
        else expect(detail).toBeNull();
        if (!edit) {
          await expect(
            saveContract(db, null, input, actor, { documentIds: [], today }),
          ).rejects.toThrow();
          await expect(
            saveContract(db, id, input, actor, {
              expectedRevision: revision,
              documentIds: [],
              today,
            }),
          ).rejects.toThrow();
        }
        if (!visible)
          await expect(
            decideContract(db, id, { type: "continue" }, actor, revision, today),
          ).rejects.toThrow();
        if (actor !== owner)
          await expect(removeContract(db, id, actor, revision)).rejects.toThrow();
      }
      const updated = await saveContract(db, id, input, accountant, {
        expectedRevision: revision,
        documentIds: [documentId],
        today,
      });
      await expect(
        saveContract(db, id, input, owner, { expectedRevision: revision, documentIds: [], today }),
      ).rejects.toThrow("読み込み直して");
      await expect(
        decideContract(db, id, { type: "continue" }, staff, revision, today),
      ).rejects.toThrow("読み込み直して");
      await decideContract(db, id, { type: "continue" }, staff, updated.revision, today);
      await decideContract(
        db,
        id,
        { type: "end", endedOn: today },
        accountant,
        updated.revision + 1,
        today,
      );
      await decideContract(db, id, { type: "reopen" }, owner, updated.revision + 2, today);
      await removeContract(db, id, owner, updated.revision + 3);
      expect(await hasAssignedContracts(db, staff.id)).toBe(false);
      expect(await getContract(db, id, staff, today)).toBeNull();
      for (const actor of [accountant, staff, other, viewer])
        await expect(restoreContract(db, id, actor, updated.revision + 4)).rejects.toThrow();
      await restoreContract(db, id, owner, updated.revision + 4);
      expect((await getContract(db, id, owner, today))?.history.map((h) => h.action)).toEqual(
        expect.arrayContaining([
          "登録",
          "変更",
          "続けることを確認",
          "終わる日を登録",
          "終わりを取り消し",
          "削除",
          "復元",
        ]),
      );
    }));
  it("証憑の空欄だけを埋め、受信箱と要対応から除外し、外すまで無効化を止める", () =>
    fixture(async ({ db, owner, options, saved, documentId, input, makeDocument }) => {
      const check = async () =>
        db.document.count({ where: { id: documentId, ...DOCUMENT_INBOX_WHERE } });
      expect(await check()).toBe(0);
      expect(await db.document.count({ where: { id: documentId, ...ACTION_EVIDENCE_WHERE } })).toBe(
        0,
      );
      expect(await db.document.findUnique({ where: { id: documentId } })).toMatchObject({
        amount: 1200n,
        partnerName: "架空の相手",
        txnDate: new Date("2026-02-01"),
        kind: "contract",
      });
      const disable = () => voidDocument(db, { id: documentId, reason: "架空の理由" }, options);
      await expect(disable()).rejects.toThrow("契約書に使っています。先に契約から外してください");
      const discarded = await makeDocument(true);
      await discardStagedDocument(db, discarded, options);
      await expect(
        saveContract(db, null, input, owner, { documentIds: [discarded], today }),
      ).rejects.toThrow("有効な証憑");
      const second = await makeDocument(true);
      const next = await saveContract(
        db,
        saved.id,
        { ...input, amount: 0n, counterparty: "変更後", agreedOn: today },
        owner,
        { expectedRevision: saved.revision, documentIds: [second, documentId], today },
      );
      expect(await db.document.findUnique({ where: { id: documentId } })).toMatchObject({
        amount: 1200n,
        partnerName: "架空の相手",
        txnDate: new Date("2026-02-01"),
      });
      expect((await getContract(db, saved.id, owner, today))?.documents.map((d) => d.id)).toEqual([
        second,
        documentId,
      ]);
      await saveContract(db, saved.id, input, owner, {
        expectedRevision: next.revision,
        documentIds: [],
        today,
      });
      expect(await check()).toBe(1);
      await expect(discardStagedDocument(db, second, options)).rejects.toThrow("保管");
      await disable();
      await expect(
        saveContract(db, null, input, owner, { documentIds: [documentId], today }),
      ).rejects.toThrow("有効な証憑");
    }));
  it("登録したときに過ぎている期限は確認済みにし、条件を変えるまで保つ", () =>
    fixture(async ({ db, owner, input }) => {
      const notice: ContractInput = { ...input, noticeValue: 2, noticeUnit: "month" };
      const { id, revision } = await saveContract(db, null, notice, owner, {
        documentIds: [],
        today,
      });
      const at = () => getContract(db, id, owner, today);
      expect(await at()).toMatchObject({
        state: "active",
        confirmedThrough: "2027-01-31",
        deadline: "2027-11-30",
      });
      await saveContract(db, id, { ...notice, title: "変更後" }, owner, {
        expectedRevision: revision,
        documentIds: [],
        today: "2026-11-01",
      });
      expect((await at())?.confirmedThrough).toBe("2027-01-31");
      await saveContract(db, id, { ...notice, noticeUnit: "day" }, owner, {
        expectedRevision: revision + 1,
        documentIds: [],
        today,
      });
      expect(await at()).toMatchObject({
        state: "review",
        confirmedThrough: null,
        deadline: "2027-01-29",
      });
      await decideContract(db, id, { type: "continue" }, owner, revision + 2, today);
      expect(await at()).toMatchObject({ state: "active", confirmedThrough: "2027-01-31" });
      await expect(
        decideContract(db, id, { type: "continue" }, owner, revision + 3, today),
      ).rejects.toThrow("契約の状態");
    }));
  it("期限のない契約を後ろに並べる", () =>
    fixture(async ({ db, owner, saved, input }) => {
      const terms: ContractInput = { ...input, endsOn: null, renewal: "open", renewMonths: null };
      const open = await saveContract(db, null, terms, owner, { documentIds: [], today });
      const ids = (await listContracts(db, owner, {}, today)).map((row) => row.id);
      expect(ids.indexOf(open.id)).toBeGreaterThan(ids.indexOf(saved.id));
    }));
  it("取引先の統合をたどり、業務委託の契約は経理以上にだけ並べる", () =>
    fixture(async ({ db, owner, accountant, staff, input }) => {
      const partner = async (name: string) =>
        db.partner.create({ data: { id: newId(), name, kind: "vendor" } });
      const a = await partner("架空の甲");
      const b = await partner("架空の乙");
      const c = await partner("架空の丙");
      const saved = await saveContract(
        db,
        null,
        { ...input, partnerId: a.id, counterparty: null },
        owner,
        { documentIds: [], today },
      );
      const id = newId();
      await db.serviceContract.create({
        data: {
          id,
          partnerId: a.id,
          work: "架空の業務",
          agreedOn: new Date(today),
          startsOn: new Date(today),
          endsOn: new Date("2027-02-01"),
          continuousFrom: new Date(today),
          compensationKind: "monthly",
          rate: 1000n,
          receiptDay: 31,
          inspectionRequired: false,
          closingDay: 31,
          dueMonths: 1,
          dueDay: 25,
          feeKind: "unknown",
          subject: false,
        },
      });
      await db.partner.update({
        where: { id: a.id },
        data: { mergedIntoId: b.id, isActive: false },
      });
      await db.partner.update({
        where: { id: b.id },
        data: { mergedIntoId: c.id, isActive: false },
      });
      for (const actor of [owner, accountant, staff]) {
        const rows = await listContracts(db, actor, { partnerId: c.id, q: "丙" }, today);
        expect(rows[0]).toMatchObject({ id: saved.id, counterparty: c.name });
        if (actor === staff) expect(rows).toHaveLength(1);
        else
          expect(rows[1]).toMatchObject({
            id,
            external: true,
            href: "/payables/contracts/" + id,
            state: "active",
            deadline: "2027-02-01",
          });
      }
      await setCompanyFeature(db, "payables", false, { actor: owner.email });
      expect(await listContracts(db, owner, { partnerId: c.id }, today)).toHaveLength(1);
    }));
  it("期限ごとに30日と7日を各1回、初回が7日以内なら7日だけ、期限後と切では送らない", () =>
    fixture(async ({ db, owner, staff, options, saved, input }) => {
      const run = async (day: string) => queueContractDeadlines(db, new Date(day + "T00:00:00Z"));
      const events = async (id: string) =>
        db.notification.findMany({
          where: { resourceId: id, kind: "contract_deadline" },
          orderBy: { eventKey: "asc" },
        });
      await run(today);
      await run(today);
      expect(await events(saved.id)).toHaveLength(1);
      await run("2027-01-24");
      await run("2027-01-25");
      expect((await events(saved.id)).map((e) => e.eventKey.split(":").at(-1))).toEqual([
        "30",
        "7",
      ]);
      const unassigned = await saveContract(db, null, { ...input, assigneeId: null }, owner, {
        documentIds: [],
        today,
      });
      await run("2027-01-25");
      expect((await events(unassigned.id))[0]?.recipientId).toBe(owner.id);
      const fixed = await saveContract(
        db,
        null,
        { ...input, renewal: "none", renewMonths: null },
        owner,
        { documentIds: [], today },
      );
      await run("2027-01-25");
      expect((await events(fixed.id))[0]?.eventKey).toMatch(/:7$/);
      await run("2027-02-01");
      expect(await events(fixed.id)).toHaveLength(1);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-25"));
      expect(
        await visibleContractNotices(db, staff.id, "contract_deadline", [fixed.id]),
      ).toHaveLength(1);
      await decideContract(
        db,
        fixed.id,
        { type: "extend", endsOn: "2027-03-31" },
        staff,
        fixed.revision,
        today,
      );
      expect(await visibleContractNotices(db, staff.id, "contract_deadline", [fixed.id])).toEqual(
        [],
      );
      expect(await countContractReviews(db, today)).toBeGreaterThan(0);
      const actions = contracts.actions!(db, today, { expenseApprovalActorId: owner.id });
      expect((await actions.next()).value).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: "contract:" + saved.id })]),
      );
      await setCompanyFeature(db, "contracts", false, options);
      await run("2027-03-25");
      expect(await events(fixed.id)).toHaveLength(1);
      expect(await visibleContractNotices(db, staff.id, "contract_deadline", [saved.id])).toEqual(
        [],
      );
      expect(await listContracts(db, owner, {}, today)).toEqual([]);
      expect(
        (await contracts.actions!(db, today, { expenseApprovalActorId: owner.id }).next()).done,
      ).toBe(true);
    }));
  it.each([
    { counterparty: null },
    { renewal: "open" },
    { renewMonths: null },
    { renewMonths: 121 },
    { amount: -1n },
    { amountUnit: null },
    { noticeValue: 1 },
    { startsOn: new Date("2027-02-01") },
  ])("DBのCHECKが不正な値を拒否する %o", (patch) =>
    fixture(async ({ db, saved }) => {
      await db.$executeRawUnsafe("SAVEPOINT check_contract");
      await expect(db.contract.update({ where: { id: saved.id }, data: patch })).rejects.toThrow();
      await db.$executeRawUnsafe("ROLLBACK TO SAVEPOINT check_contract");
    }),
  );
});
