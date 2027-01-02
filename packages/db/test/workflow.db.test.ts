// Requires features: workflow
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WORKFLOW_TEMPLATES,
  saveWorkflowForm,
  saveWorkflowRequest,
  getWorkflowRequest,
  transitionWorkflowRequest,
  previewWorkflowRoute,
  reassignWorkflowStep,
  loadWorkflowAttachment,
  listWorkflowRequests,
  workflowExport,
  visibleWorkflowNotices,
  queueOverdueWorkflowApprovals,
  canListAllWorkflowRequests,
  featureBackupDenial,
  setCompanyFeature,
  countOpenFeatureWork,
  newId,
  type Db,
  type WorkflowFormInput,
  type ExpenseReportActor,
} from "../src";
import { workflow } from "../src/features/workflow";
import { testPrisma } from "./support/prisma";
import { hasTestDatabase } from "./support/database";

const template = WORKFLOW_TEMPLATES[0]!.input;
const values = {
  purpose: "架空の目的",
  date: "2027-01-02",
  amount: "100,000",
  reason: "架空の理由",
};
const rollback = new Error("rollback workflow");
async function setup(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  const options = { actor: owner.email };
  await setCompanyFeature(db, "workflow", true, options);
  const create = (role: ExpenseReportActor["role"], managerId?: string) =>
    db.user.create({
      data: {
        id: newId(),
        email: newId() + "@example.invalid",
        role,
        managerId: managerId ?? null,
      },
    });
  const manager = await create("employee");
  const staff = await create("employee", manager.id);
  const other = await create("employee");
  const accountant = await create("accountant");
  const viewer = await create("viewer");
  const form = await saveWorkflowForm(db, null, template, options);
  const input = { formId: form.id, title: "架空の件名", values };
  const submit = async () => {
    const saved = await saveWorkflowRequest(db, null, input, staff);
    await transitionWorkflowRequest(db, saved.id, "submit", "", staff, saved.revision);
    return saved.id;
  };
  return { owner, options, manager, staff, other, accountant, viewer, form, input, submit, db };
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
const specified = (userId: string): WorkflowFormInput["steps"][number] => ({
  approver: "user",
  userId,
  minAmount: null,
});
describe.skipIf(!hasTestDatabase)("稟議・届出", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("上長、既定、本人、連続する同じ人、金額の境界、承認の省略", () =>
    fixture(async ({ db, owner, staff, manager, other, accountant }) => {
      const route = (id: string, amount: bigint, steps = template.steps) =>
        previewWorkflowRoute(db, { steps }, amount, id);
      expect(await route(staff.id, 99999n)).toMatchObject({ approvers: [{ id: manager.id }] });
      expect(await route(staff.id, 100000n)).toMatchObject({
        approvers: [{ id: manager.id }, { id: owner.id }],
      });
      expect(await route(other.id, 100000n)).toMatchObject({ approvers: [{ id: owner.id }] });
      expect(
        await route(staff.id, 100000n, [
          specified(staff.id),
          specified(manager.id),
          specified(manager.id),
        ]),
      ).toMatchObject({ approvers: [{ id: manager.id }] });
      expect(await route(staff.id, 0n, [specified(staff.id)])).toMatchObject({
        approvers: [{ id: manager.id }],
      });
      await db.user.update({ where: { id: manager.id }, data: { isActive: false } });
      expect(await route(staff.id, 0n, [specified(manager.id)])).toHaveProperty("error");
      expect(await route(staff.id, 0n)).toMatchObject({ approvers: [{ id: owner.id }] });
      await db.user.updateMany({ where: { role: "owner" }, data: { isActive: false } });
      expect(await route(accountant.id, 0n)).toEqual({ approvers: [], skipped: true });
      expect(await route(other.id, 0n)).toHaveProperty("error");
    }));
  it("差戻しと取り下げのあとも番号と前の回を保持する", () =>
    fixture(async ({ db, staff, manager, owner, submit }) => {
      const id = await submit();
      const row = await getWorkflowRequest(db, id, staff);
      await expect(transitionWorkflowRequest(db, id, "approve", "", staff, 1)).rejects.toThrow();
      await expect(transitionWorkflowRequest(db, id, "return", "", manager, 1)).rejects.toThrow();
      await transitionWorkflowRequest(db, id, "return", "確認", manager, 1);
      await transitionWorkflowRequest(db, id, "submit", "", staff, 2);
      await transitionWorkflowRequest(db, id, "approve", "", manager, 3);
      await transitionWorkflowRequest(db, id, "withdraw", "", staff, 4);
      for (const user of [owner, manager])
        expect(await getWorkflowRequest(db, id, user)).toBeNull();
      await transitionWorkflowRequest(db, id, "submit", "", staff, 5);
      expect(await getWorkflowRequest(db, id, staff)).toMatchObject({
        no: row!.no,
        steps: [{ status: "pending" }, { status: "waiting" }],
      });
      expect(
        await db.workflowStep.findFirst({ where: { requestId: id, round: 1, position: 1 } }),
      ).toMatchObject({ comment: "確認", status: "returned" });
      await transitionWorkflowRequest(db, id, "approve", "", manager, 6);
      expect(await transitionWorkflowRequest(db, id, "approve", "", owner, 7)).toBe("approved");
      expect(await db.workflowStep.count({ where: { requestId: id } })).toBe(6);
    }));
  it("下書きは本人だけが見られる", () =>
    fixture(async ({ db, owner, staff, input }) => {
      const { id } = await saveWorkflowRequest(db, null, input, staff);
      expect(await getWorkflowRequest(db, id, staff)).toMatchObject({ status: "draft" });
      expect(await getWorkflowRequest(db, id, owner)).toBeNull();
      const all = await listWorkflowRequests(db, owner, { scope: "all" });
      expect(all.rows.map((row) => row.id)).not.toContain(id);
    }));
  it("使わなくなった様式の下書きも、本人だけが取り消せる", () =>
    fixture(async ({ db, staff, manager, form, input, submit }) => {
      const { id, revision } = await saveWorkflowRequest(db, null, input, staff);
      await db.workflowForm.update({ where: { id: form.id }, data: { isActive: false } });
      expect(await getWorkflowRequest(db, id, staff)).toMatchObject({
        can: { edit: false, cancel: true },
      });
      await expect(
        transitionWorkflowRequest(db, id, "cancel", "", manager, revision),
      ).rejects.toThrow();
      expect(await transitionWorkflowRequest(db, id, "cancel", "", staff, revision)).toBe(
        "cancelled",
      );
      const own = await listWorkflowRequests(db, staff, { scope: "own" });
      expect(own.rows.map((row) => row.id)).not.toContain(id);
      expect(
        await db.auditLog.count({ where: { entityId: id, actor: staff.email } }),
      ).toBeGreaterThan(1);
      await db.workflowForm.update({ where: { id: form.id }, data: { isActive: true } });
      const sent = await submit();
      const row = await getWorkflowRequest(db, sent, staff);
      expect(row!.can.cancel).toBe(false);
      await expect(
        transitionWorkflowRequest(db, sent, "cancel", "", staff, row!.revision),
      ).rejects.toThrow();
    }));
  it("様式を変えても提出済みの内容と閲覧範囲を固定し、切でも承認できる", () =>
    fixture(
      async ({
        db,
        owner,
        staff,
        manager,
        other,
        accountant,
        viewer,
        form,
        options,
        input,
        submit,
      }) => {
        const id = await submit();
        await saveWorkflowForm(
          db,
          form.id,
          {
            ...template,
            name: "変更後",
            accountantVisible: true,
            fields: template.fields.slice(0, 2),
          },
          { ...options, expectedRevision: form.revision },
        );
        for (const user of [owner, staff, manager])
          expect(await getWorkflowRequest(db, id, user)).toMatchObject({
            form: { name: template.name },
          });
        for (const user of [viewer, other, accountant])
          expect(await getWorkflowRequest(db, id, user)).toBeNull();
        expect(await canListAllWorkflowRequests(db, accountant)).toBe(false);
        expect((await listWorkflowRequests(db, accountant, { scope: "all" })).rows).toEqual([]);
        expect(await workflowExport(db, accountant, { formId: form.id })).toBeNull();
        expect((await workflowExport(db, owner, { formId: form.id }))?.[0]).toContain("効果・理由");
        expect(await featureBackupDenial(db, accountant)).toBe(
          "全データの控えには、稟議・届出をすべて見られる権限が必要です",
        );
        expect(await featureBackupDenial(db, owner)).toBeNull();
        const second = await submit();
        expect(await getWorkflowRequest(db, second, accountant)).toMatchObject({
          form: { name: "変更後" },
        });
        expect(
          (await listWorkflowRequests(db, accountant, { scope: "all" })).rows.map((r) => r.id),
        ).toEqual([second]);
        await setCompanyFeature(db, "workflow", false, options);
        await expect(saveWorkflowRequest(db, null, input, staff)).rejects.toThrow();
        expect((await countOpenFeatureWork(db)).workflow).toBe(2);
        await transitionWorkflowRequest(db, id, "approve", "", manager, 1);
        await transitionWorkflowRequest(db, id, "approve", "", owner, 2);
        expect((await countOpenFeatureWork(db)).workflow).toBe(1);
      },
    ));
  it("無効になった承認者を管理者が変更する", () =>
    fixture(async ({ db, owner, staff, manager, other, submit }) => {
      const id = await submit();
      await db.user.update({ where: { id: manager.id }, data: { isActive: false } });
      const inbox = await workflow.actions!(db, "2027-01-02", {
        expenseApprovalActorId: owner.id,
        commentRole: "owner",
      }).next();
      expect(inbox.value).toContainEqual(expect.objectContaining({ title: "承認者が不在の申請" }));
      await expect(reassignWorkflowStep(db, id, staff.id, "交代", owner, 1)).rejects.toThrow();
      await reassignWorkflowStep(db, id, other.id, "交代", owner, 1);
      expect(await visibleWorkflowNotices(db, manager.id, "workflow_requested", [id])).toEqual([]);
      const notices = await visibleWorkflowNotices(db, other.id, "workflow_requested", [id]);
      expect(notices[0]?.detail).toContain("架空の件名");
      expect(notices[0]?.detail).not.toContain(values.purpose);
      const later = new Date(Date.now() + 4 * 86400000);
      await queueOverdueWorkflowApprovals(db, later);
      await queueOverdueWorkflowApprovals(db, later);
      expect(
        await db.notification.count({
          where: { resourceId: id, eventKey: { startsWith: "workflow_reminder:" } },
        }),
      ).toBe(1);
      expect(await getWorkflowRequest(db, id, other)).toMatchObject({
        can: { decide: true },
        history: [{}, { reason: "交代" }],
      });
      expect(await getWorkflowRequest(db, id, manager)).toBeNull();
      expect(await transitionWorkflowRequest(db, id, "reject", "確認", other, 2)).toBe("rejected");
    }));
  it("添付と入力を検証し、値を監査に残さない", () =>
    fixture(async ({ db, staff, other, input }) => {
      vi.stubEnv(
        "NIHO_FINANCE_PERSONAL_DATA_KEYS",
        JSON.stringify({
          active: "fixture",
          keys: { fixture: Buffer.alloc(32, 3).toString("base64url") },
        }),
      );
      const file = (size: number) => ({
        bytes: Buffer.alloc(size),
        mime: "application/pdf",
        name: "架空.pdf",
      });
      for (const add of [[file(3000001)], Array(6).fill(file(1)), Array(4).fill(file(3000000))])
        await expect(saveWorkflowRequest(db, null, input, staff, { add })).rejects.toMatchObject({
          field: "attachments",
        });
      for (const values of [{ amount: "1.5" }, { date: "2027-02-29" }])
        await expect(saveWorkflowRequest(db, null, { ...input, values }, staff)).rejects.toThrow();
      const draft = await saveWorkflowRequest(db, null, { ...input, values: {} }, staff, {
        add: [file(10)],
      });
      await expect(
        transitionWorkflowRequest(db, draft.id, "submit", "", staff, 0),
      ).rejects.toThrow();
      const attachment = (await getWorkflowRequest(db, draft.id, staff))!.attachments[0]!;
      expect(await loadWorkflowAttachment(db, attachment.id, other)).toBeNull();
      expect((await loadWorkflowAttachment(db, attachment.id, staff))?.bytes).toEqual(
        file(10).bytes,
      );
      await saveWorkflowRequest(db, draft.id, input, staff, {
        expectedRevision: 0,
        removeAttachmentIds: [attachment.id],
      });
      expect(await loadWorkflowAttachment(db, attachment.id, staff)).toBeNull();
      expect(
        JSON.stringify(await db.auditLog.findMany({ where: { entityId: draft.id } })),
      ).not.toContain("架空");
    }));
  it("同じ版への同時承認は1段だけ進む", async () => {
    const db = testPrisma();
    const { manager, submit } = await setup(db);
    const id = await submit();
    const approve = () => transitionWorkflowRequest(db, id, "approve", "", manager, 1);
    const results = await Promise.allSettled([approve(), approve()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await getWorkflowRequest(db, id, manager)).toMatchObject({
      revision: 2,
      status: "pending",
      steps: [{ status: "approved" }, { status: "pending" }],
    });
  });
});
