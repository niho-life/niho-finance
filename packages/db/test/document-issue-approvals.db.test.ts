// Requires features: invoicing
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDocumentIssueRequest,
  createInvoiceDraft,
  decideDocumentIssueRequest,
  getDocumentApprovalTypes,
  getDocumentIssueApproval,
  issueInvoice,
  issueSaleReceipt,
  postSimpleEntry,
  loadActionCenter,
  newId,
  saveDocumentIssueRequest,
  setDocumentApprovalTypes,
  submitDocumentIssueRequest,
  type Db,
  type PrismaClient,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const applicant = { id: newId(), email: "document-applicant@example.com" };
const manager = { id: newId(), email: "document-manager@example.com" };
const stranger = { id: newId(), email: "document-stranger@example.com" };
const actor = "document-accountant@example.com";

describe.skipIf(!hasTestDatabase)("document issue approvals", () => {
  let prisma: PrismaClient;
  let db: Db;
  let partnerId: string;

  beforeAll(() => {
    prisma = testPrisma();
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function withFixtures(test: () => Promise<void>) {
    const rollback = new Error("roll back document approval fixtures");
    await expect(
      prisma.$transaction(
        async (tx) => {
          db = tx;
          await createFiscalYear(tx, {
            no: 21930,
            startDate: "2193-04-01",
            endDate: "2194-03-31",
            lockedThrough: "2193-04-30",
          });
          await tx.user.create({ data: { ...manager, name: "架空承認者", role: "employee" } });
          await tx.user.create({
            data: { ...applicant, name: "架空申請者", role: "employee", managerId: manager.id },
          });
          await tx.user.create({ data: { ...stranger, name: "架空の別利用者", role: "employee" } });
          partnerId = (await tx.partner.findFirstOrThrow({ where: { kind: "customer" } })).id;
          await test();
          throw rollback;
        },
        { timeout: 20_000 },
      ),
    ).rejects.toBe(rollback);
  }

  const values = (issueDate = "2193-06-01") => ({
    partnerId,
    title: "架空の発行申請",
    issueDate,
    dueDate: "2193-06-30",
    pricesIncludeTax: false,
    note: "",
    lines: [{ name: "架空の制作", quantity: "1", unitPrice: "10000", taxCategoryCode: "sales_10" }],
  });

  it("issues a sole owner's request and records the skipped approval", () =>
    withFixtures(async () => {
      const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
      await db.user.updateMany({ where: { id: { not: owner.id } }, data: { isActive: false } });
      await setDocumentApprovalTypes(db, ["invoice"], owner.email);
      const request = await createDocumentIssueRequest(
        db,
        { type: "invoice", values: { ...values(), dueDate: "" } },
        owner,
      );
      expect(await submitDocumentIssueRequest(db, request.id, owner)).toMatchObject({
        status: "approved",
        invoiceId: request.invoiceId,
      });
      const issued = await getDocumentIssueApproval(db, request.id, owner.id);
      expect(issued?.row).toMatchObject({ approvalSkipped: true, approverId: null });
      expect(issued?.document?.number).toMatch(/^INV-2193-\d+$/);
      expect(issued?.document?.dueDate).toBeNull();
      expect(
        await db.auditLog.findFirst({
          where: { entityId: request.invoiceId!, action: "invoice.approval.submit" },
        }),
      ).toMatchObject({
        reason: "承認なし（承認できる人がいない）",
      });
      expect(
        await db.notification.count({
          where: { resourceId: request.id, kind: "document_approval_requested" },
        }),
      ).toBe(0);
      await expect(submitDocumentIssueRequest(db, request.id, owner)).rejects.toThrow(/下書き/);
    }));

  it("uses the standard issue path when unset and only issues a submitted document by its assigned approver", () =>
    withFixtures(async () => {
      expect(await getDocumentApprovalTypes(db)).toEqual([]);
      await expect(
        createDocumentIssueRequest(db, { type: "invoice", values: values() }, applicant),
      ).rejects.toThrow("設定されていません");
      const standard = await createInvoiceDraft(db, { ...values(), docType: "invoice" }, { actor });
      await expect(issueInvoice(db, standard.id, { actor })).resolves.toMatchObject({
        status: "issued",
      });

      await setDocumentApprovalTypes(db, ["invoice", "quote"], actor);
      const request = await createDocumentIssueRequest(
        db,
        { type: "invoice", values: values() },
        applicant,
      );
      expect(request.status).toBe("draft");
      expect(await getDocumentIssueApproval(db, request.id, stranger.id)).toBeNull();
      await submitDocumentIssueRequest(db, request.id, applicant);
      await expect(issueInvoice(db, request.invoiceId!, { actor })).rejects.toThrow("承認");
      await expect(saveDocumentIssueRequest(db, request.id, values(), applicant)).rejects.toThrow(
        "本人の下書き",
      );
      await expect(
        decideDocumentIssueRequest(db, request.id, { approve: true }, stranger),
      ).rejects.toThrow("割り当て");
      const action = await loadActionCenter(db, "2193-06-01", {
        commentRole: "accountant",
        expenseApprovalActorId: manager.id,
      });
      expect(action.items.some((item) => item.href === `/me/issue-requests/${request.id}`)).toBe(
        true,
      );
      expect(
        await db.notification.count({
          where: {
            recipientId: manager.id,
            kind: "document_approval_requested",
            resourceId: request.id,
          },
        }),
      ).toBe(1);
      const previous = await db.journalEntry.count();
      const result = await decideDocumentIssueRequest(db, request.id, { approve: true }, manager);
      expect(result.status).toBe("approved");
      expect(await db.journalEntry.count()).toBe(previous + 1);
      const document = await getDocumentIssueApproval(db, request.id, applicant.id);
      expect(document?.document?.number).toMatch(/^INV-2193-\d+$/);
      expect(
        await db.notification.count({
          where: {
            recipientId: applicant.id,
            kind: "document_approval_completed",
            resourceId: request.id,
          },
        }),
      ).toBe(1);
    }));

  it("issues the amounts the approver saw after the rounding of the partner changes", () =>
    withFixtures(async () => {
      await setDocumentApprovalTypes(db, ["invoice"], actor);
      await db.partner.update({ where: { id: partnerId }, data: { invoiceRounding: "truncate" } });
      const [line] = values().lines;
      const request = await createDocumentIssueRequest(
        db,
        { type: "invoice", values: { ...values(), lines: [{ ...line, unitPrice: "15" }] } },
        applicant,
      );
      await submitDocumentIssueRequest(db, request.id, applicant);
      await db.partner.update({ where: { id: partnerId }, data: { invoiceRounding: "half_up" } });
      const seen = await getDocumentIssueApproval(db, request.id, manager.id);
      expect(seen?.document?.total).toBe(16n);
      await decideDocumentIssueRequest(db, request.id, { approve: true }, manager);
      const issued = await getDocumentIssueApproval(db, request.id, manager.id);
      expect(issued?.document).toMatchObject({ status: "issued", invoiceRounding: "truncate" });
      expect(issued?.document?.total).toBe(16n);
    }));

  it("returns an application dated in a closed month, then issues after the author edits and resubmits", () =>
    withFixtures(async () => {
      await setDocumentApprovalTypes(db, ["quote"], actor);
      const request = await createDocumentIssueRequest(
        db,
        { type: "quote", values: values("2193-04-25") },
        applicant,
      );
      await submitDocumentIssueRequest(db, request.id, applicant);
      const rejected = await decideDocumentIssueRequest(db, request.id, { approve: true }, manager);
      expect(rejected.status).toBe("returned");
      expect(rejected.reason).toContain("締めた期間");
      expect((await getDocumentIssueApproval(db, request.id, applicant.id))?.document?.status).toBe(
        "draft",
      );
      await saveDocumentIssueRequest(db, request.id, values(), applicant);
      await submitDocumentIssueRequest(db, request.id, applicant);
      await expect(
        decideDocumentIssueRequest(db, request.id, { approve: true }, manager),
      ).resolves.toMatchObject({ status: "approved" });
    }));

  it("allows an employee to request a receipt only for their own paid sale", () =>
    withFixtures(async () => {
      await setDocumentApprovalTypes(db, ["receipt"], actor);
      await createFiscalYear(db, { no: 21931, startDate: "2021-04-01", endDate: "2022-03-31" });
      const refs = await seededRefs(db);
      const wallet = await db.wallet.findFirstOrThrow({ where: { name: "架空銀行 普通" } });
      const entry = await postSimpleEntry(
        db,
        {
          type: "income",
          timing: "settled",
          description: "架空の受領額",
          entryDate: "2021-08-20",
          amount: "1100",
          accountId: refs.account("4040"),
          segmentId: refs.segment("corporate"),
          taxCategoryCode: "sales_10",
          counterpart: `wallet:${wallet.id}`,
        },
        { actor: applicant.email },
      );
      const payload = {
        type: "receipt",
        source: { kind: "sale", id: entry.id },
        values: { issueDate: "2021-08-21" },
      };
      await expect(createDocumentIssueRequest(db, payload, stranger)).rejects.toThrow("本人が扱う");
      const request = await createDocumentIssueRequest(db, payload, applicant);
      await saveDocumentIssueRequest(
        db,
        request.id,
        { issueDate: "2021-08-21", proviso: "架空の作業代" },
        applicant,
      );
      const audit = await db.auditLog.findMany({
        where: {
          entityId: request.id,
          action: { in: ["document_issue_approval.create", "document_issue_approval.update"] },
        },
      });
      expect(audit.map(({ action }) => action).sort()).toEqual([
        "document_issue_approval.create",
        "document_issue_approval.update",
      ]);
      expect(
        audit.find(({ action }) => action === "document_issue_approval.update")?.after,
      ).toMatchObject({
        proviso: "架空の作業代",
      });
      await submitDocumentIssueRequest(db, request.id, applicant);
      await expect(issueSaleReceipt(db, entry.id, payload.values, { actor })).rejects.toThrow(
        "承認の申請",
      );
      const count = await db.journalEntry.count();
      const result = await decideDocumentIssueRequest(db, request.id, { approve: true }, manager);
      expect(result.status).toBe("approved");
      expect(await db.receipt.findUnique({ where: { id: result.receiptId! } })).toMatchObject({
        journalEntryId: entry.id,
        amount: 1100n,
      });
      expect(await db.journalEntry.count()).toBe(count);
    }));
});
