// Requires features: expenses
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APPROVAL_SKIPPED_LABEL,
  attachPaymentRequestInvoice,
  getExpenseReport,
  getPaymentRequest,
  getPreapprovalRequest,
  getPreapprovalSettings,
  listExpenseItems,
  loadActionCenter,
  loadPreapprovalAttachment,
  registerDocument,
  saveExpenseReport,
  savePreapprovalThreshold,
  setCompanyFeature,
  savePreapprovalRequest,
  transitionPreapproval,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const fields = {
  title: "架空の出張",
  purpose: "架空の取引先との打合せ",
  plannedOn: "2026-12-20",
  estimatedAmount: "25,000",
  method: "reimbursement",
  memo: "",
};

describe.skipIf(!hasTestDatabase)("事前申請", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("申請・差戻し・却下を記録し、添付と承認を担当者に限る", async () => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({
        active: "fixture",
        keys: { fixture: Buffer.alloc(32, 3).toString("base64url") },
      }),
    );
    const rollback = new Error("rollback preapproval");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
        const employee = await tx.user.create({
          data: {
            id: "advance-employee",
            email: "advance-employee@example.com",
            role: "employee",
            managerId: owner.id,
          },
        });
        const other = await tx.user.create({
          data: { id: "advance-other", email: "advance-other@example.com", role: "employee" },
        });
        await setCompanyFeature(tx, "preapproval", false, { actor: owner.email });
        await expect(savePreapprovalRequest(tx, null, fields, employee)).rejects.toThrow(/設定/);
        await setCompanyFeature(tx, "preapproval", true, { actor: owner.email });
        await savePreapprovalThreshold(tx, "20,000", { actor: owner.email });
        expect(await getPreapprovalSettings(tx)).toEqual({ enabled: true, threshold: 20_000n });
        const before = await tx.journalEntry.count();
        const bytes = Buffer.from("%PDF-事前申請の添付");
        const request = await savePreapprovalRequest(tx, null, fields, employee, {
          bytes,
          name: "架空.pdf",
          mime: "application/pdf",
        });
        expect(await getPreapprovalRequest(tx, request.id, other)).toBeNull();
        expect(await loadPreapprovalAttachment(tx, request.id, other)).toBeNull();
        expect((await loadPreapprovalAttachment(tx, request.id, owner))?.bytes).toEqual(bytes);
        await expect(
          transitionPreapproval(tx, request.id, "submit", "", employee, 0),
        ).resolves.toBe("pending");
        const inbox = await loadActionCenter(tx, "2026-12-16", {
          expenseApprovalActorId: owner.id,
        });
        expect(inbox.items.some((item) => item.href === `/me/preapprovals/${request.id}`)).toBe(
          true,
        );
        await expect(
          transitionPreapproval(tx, request.id, "approve", "", other, 1),
        ).rejects.toThrow(/操作/);
        await expect(
          transitionPreapproval(tx, request.id, "return", "日程を確認", owner, 1),
        ).resolves.toBe("returned");
        await expect(
          transitionPreapproval(tx, request.id, "submit", "", employee, 1),
        ).rejects.toThrow(/読み込み/);
        await expect(
          transitionPreapproval(tx, request.id, "submit", "", employee, 2),
        ).resolves.toBe("pending");
        await expect(
          transitionPreapproval(tx, request.id, "withdraw", "", employee, 3),
        ).resolves.toBe("draft");
        await expect(
          transitionPreapproval(tx, request.id, "submit", "", employee, 4),
        ).resolves.toBe("pending");
        await expect(
          transitionPreapproval(tx, request.id, "reject", "出張が中止", owner, 5),
        ).resolves.toBe("rejected");
        expect(
          await tx.notification.count({
            where: {
              resourceId: request.id,
              recipientId: employee.id,
              kind: { in: ["preapproval_returned", "preapproval_rejected"] },
            },
          }),
        ).toBe(2);
        expect(
          await tx.auditLog.count({
            where: {
              entityId: request.id,
              action: {
                in: [
                  "preapproval.submit",
                  "preapproval.return",
                  "preapproval.reject",
                  "preapproval.withdraw",
                ],
              },
            },
          }),
        ).toBe(6);
        expect(await tx.journalEntry.count()).toBe(before);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("承認済みの本人の申請を引き継ぎ、単独の管理者は承認を省く", async () => {
    const rollback = new Error("rollback handoff");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
        await tx.user.updateMany({ where: { id: { not: owner.id } }, data: { isActive: false } });
        const employee = await tx.user.create({
          data: {
            id: "advance-handoff",
            email: "advance-handoff@example.com",
            role: "employee",
            managerId: owner.id,
          },
        });
        await setCompanyFeature(tx, "preapproval", true, { actor: owner.email });
        const before = await tx.journalEntry.count();
        const expense = await savePreapprovalRequest(tx, null, fields, employee);
        await transitionPreapproval(tx, expense.id, "submit", "", employee, 0);
        await transitionPreapproval(tx, expense.id, "approve", "", owner, 1);
        const item = (await listExpenseItems(tx)).find(({ transportDefault }) => transportDefault);
        if (!item) throw new Error("missing expense item");
        const report = await saveExpenseReport(
          tx,
          {
            title: fields.title,
            preapprovalId: expense.id,
            lines: [
              { itemId: item.id, spentOn: fields.plannedOn, description: "架空", amount: "28000" },
            ],
          },
          employee,
        );
        expect((await getExpenseReport(tx, report, employee))?.preapproval).toEqual({
          id: expense.id,
          title: fields.title,
          estimatedAmount: 25_000n,
        });
        await expect(
          saveExpenseReport(
            tx,
            { title: fields.title, lines: [], preapprovalId: expense.id },
            owner,
          ),
        ).rejects.toThrow(/本人/);

        const input = { ...fields, method: "invoice" };
        const invoice = await savePreapprovalRequest(tx, null, input, owner);
        await expect(transitionPreapproval(tx, invoice.id, "submit", "", owner, 0)).resolves.toBe(
          "approved",
        );
        expect(await getPreapprovalRequest(tx, invoice.id, owner)).toMatchObject({
          approverId: null,
          approvalSkipped: true,
        });
        expect(
          await tx.auditLog.findFirst({
            where: { entityId: invoice.id, action: "preapproval.submit" },
          }),
        ).toMatchObject({ reason: APPROVAL_SKIPPED_LABEL });
        expect(await tx.notification.count({ where: { resourceId: invoice.id } })).toBe(0);

        await setCompanyFeature(tx, "preapproval", false, { actor: owner.email });
        const { document } = await registerDocument(
          tx,
          {
            storageKey: "documents/2026/12/advance-handoff.pdf",
            kind: "invoice_in",
            mime: "application/pdf",
            source: "upload",
            originalName: "架空.pdf",
            sha256: randomBytes(32).toString("hex"),
            byteSize: 100,
          },
          { actor: owner.email },
        );
        const payment = await attachPaymentRequestInvoice(tx, document.id, owner, invoice.id);
        expect(await attachPaymentRequestInvoice(tx, document.id, owner, invoice.id)).toBe(payment);
        expect(await getPaymentRequest(tx, payment, owner)).toMatchObject({
          description: fields.title,
          preset: { amount: "25000" },
          preapproval: { id: invoice.id },
        });
        expect(await tx.journalEntry.count()).toBe(before);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
