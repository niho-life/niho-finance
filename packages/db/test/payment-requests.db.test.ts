import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  attachPaymentRequestInvoice,
  claimNotificationDelivery,
  finishNotificationDelivery,
  queueNotification,
  getPaymentRequest,
  loadActionCenter,
  newId,
  registerDocument,
  registerPayable,
  replaceDocument,
  savePaymentRequest,
  transitionPaymentRequest,
  type ExpenseReportActor,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs } from "./support/refs";

describe.skipIf(!hasTestDatabase)("invoice payment requests", () => {
  it("deduplicates uploads and direct registrations, then posts the same ledger at approval", async () => {
    const rollback = new Error("roll back payment request fixtures");
    const db = testPrisma();
    await expect(
      db.$transaction(
        async (tx) => {
          const refs = await seededRefs(tx);
          const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
          await tx.user.updateMany({ where: { id: { not: owner.id } }, data: { isActive: false } });
          const { id, email } = await tx.user.create({
            data: {
              id: newId(),
              email: "fictional-ap-employee@example.com",
              role: "employee",
              managerId: owner.id,
            },
          });
          const requester: ExpenseReportActor = { id, email, role: "employee" };
          const approver: ExpenseReportActor = { id: owner.id, email: owner.email, role: "owner" };
          const actor = { actor: owner.email };
          const partner = await tx.partner.create({
            data: {
              id: newId(),
              kind: "vendor",
              name: "架空請求元",
              defaultAccountId: refs.account("5100"),
            },
          });
          const invoice = async () =>
            (
              await registerDocument(
                tx,
                {
                  storageKey: `documents/2026/12/${newId()}.pdf`,
                  kind: "invoice_in",
                  mime: "application/pdf",
                  source: "upload",
                  originalName: "架空の請求書.pdf",
                  sha256: randomBytes(32).toString("hex"),
                  byteSize: 2400,
                },
                actor,
              )
            ).document.id;
          const invoiceDate = "2026-12-01";
          const documentId = await invoice();
          await tx.document.update({
            where: { id: documentId },
            data: {
              extraction: {
                version: 1,
                status: "proposed",
                readAt: "2026-12-01T03:00:00.000Z",
                provider: "test",
                model: "fixture",
                reading: {
                  documentType: "invoice",
                  legible: true,
                  issuerName: "架空請求元",
                  registrationNumber: null,
                  registrationNumberAsPrinted: null,
                  transactionDate: invoiceDate,
                  transactionDateAsPrinted: invoiceDate,
                  currency: "JPY",
                  totalAmount: "11000",
                  rates: [
                    {
                      ratePercent: 8,
                      amount: "11000",
                      taxIncluded: true,
                      taxAmount: null,
                      inclusiveAmount: "11000",
                    },
                  ],
                  description: "架空の仕入",
                },
              },
            },
          });
          const request = await attachPaymentRequestInvoice(tx, documentId, requester);
          expect(await attachPaymentRequestInvoice(tx, documentId, requester)).toBe(request);
          await expect(
            attachPaymentRequestInvoice(tx, documentId, { ...requester, id: newId() }),
          ).rejects.toThrow("支払依頼");
          expect(await getPaymentRequest(tx, request, { ...requester, id: newId() })).toBeNull();
          const input = {
            partnerId: partner.id,
            invoiceDate,
            dueDate: "2026-12-31",
            invoiceNumber: "No. Ｆ００１",
            amount: "11000",
            description: "架空の仕入",
          };
          const named = await attachPaymentRequestInvoice(tx, await invoice(), requester);
          await savePaymentRequest(tx, named, {}, requester, false);
          expect(await getPaymentRequest(tx, named, requester)).toMatchObject({
            amount: null,
            invoiceDate: null,
            partnerId: null,
          });
          await expect(
            savePaymentRequest(tx, named, { amount: {} }, requester, false),
          ).rejects.toThrow();
          const free = {
            ...input,
            partnerId: "",
            partnerName: "架空の編集者",
            invoiceNumber: "架空の名前だけ",
            dueDate: "",
          };
          await savePaymentRequest(tx, named, free, requester, true);
          expect(await getPaymentRequest(tx, named, approver)).toMatchObject({
            partnerId: null,
            preset: { partnerName: free.partnerName, dueDate: "2027-01-31" },
          });
          const duplicate = await attachPaymentRequestInvoice(tx, await invoice(), requester);
          await expect(savePaymentRequest(tx, duplicate, free, requester, true)).rejects.toThrow(
            "請求書番号",
          );
          await transitionPaymentRequest(tx, named, "approve", "", approver, {
            isIndividual: true,
          });
          const namedPosted = await tx.paymentRequest.findUniqueOrThrow({
            where: { id: named },
            include: {
              partner: true,
              document: true,
              registrationEntry: { include: { payableWithholding: true } },
            },
          });
          expect(namedPosted.partner).toMatchObject({
            name: free.partnerName,
            kind: "vendor",
            isIndividual: true,
          });
          expect(namedPosted.document.partnerId).toBe(namedPosted.partnerId);
          expect(namedPosted.registrationEntry?.payableWithholding?.kind).toBe("unknown");
          const skipped = await attachPaymentRequestInvoice(tx, await invoice(), approver);
          await savePaymentRequest(
            tx,
            skipped,
            { ...input, invoiceNumber: "架空の承認なし" },
            approver,
            true,
          );
          const saved = await getPaymentRequest(tx, skipped, approver);
          expect(saved).toMatchObject({ status: "payable", approverId: null });
          expect(saved?.registrationEntryId).toBeTypeOf("string");
          expect(
            await tx.journalLine.count({
              where: {
                journalEntryId: saved!.registrationEntryId!,
                side: "debit",
                account: { code: { not: "1400" } },
              },
            }),
          ).toBe(1);
          expect(
            await tx.auditLog.findFirst({
              where: { entityId: skipped, action: "payment_request.submit" },
            }),
          ).toMatchObject({ reason: "承認なし（承認できる人がいない）" });
          // Changing the partner must refresh the tax category inherited from its default.
          await tx.partner.update({
            where: { id: partner.id },
            data: { defaultTaxCategoryCode: "purchase_10" },
          });
          const otherPartner = await tx.partner.create({
            data: {
              id: newId(),
              kind: "vendor",
              name: "架空の別請求元",
              defaultAccountId: refs.account("5100"),
              defaultTaxCategoryCode: "purchase_8r",
            },
          });
          const draft = await attachPaymentRequestInvoice(tx, await invoice(), requester);
          const draftInput = { ...input, invoiceNumber: "税区分確認" };
          await savePaymentRequest(tx, draft, draftInput, requester, false);
          expect((await getPaymentRequest(tx, draft, requester))?.taxCategoryCode).toBe(
            "purchase_10",
          );
          await savePaymentRequest(
            tx,
            draft,
            { ...draftInput, partnerId: otherPartner.id },
            requester,
            false,
          );
          expect((await getPaymentRequest(tx, draft, requester))?.taxCategoryCode).toBe(
            "purchase_8r",
          );
          // Isolate the delivery queue while this transaction is rolled back.
          await tx.notification.updateMany({
            where: { status: { in: ["pending", "sending"] } },
            data: { status: "skipped" },
          });
          await savePaymentRequest(tx, request, input, requester, true);
          expect(
            await tx.notification.findFirst({ where: { resourceId: request, status: "pending" } }),
          ).toMatchObject({ recipientId: owner.id, kind: "approval_requested" });
          await transitionPaymentRequest(tx, request, "return", "支払期日を確認", approver);
          expect(
            await tx.notification.findFirst({
              where: { resourceId: request, kind: "approval_requested" },
            }),
          ).toMatchObject({ status: "skipped" });
          expect(
            await tx.notification.findFirst({
              where: { resourceId: request, kind: "expense_returned" },
            }),
          ).toMatchObject({ recipientId: requester.id, status: "pending" });
          await savePaymentRequest(tx, request, input, requester, true);
          const rejected = await attachPaymentRequestInvoice(tx, await invoice(), requester);
          await savePaymentRequest(
            tx,
            rejected,
            { ...input, invoiceNumber: "試験却下" },
            requester,
            true,
          );
          await transitionPaymentRequest(tx, rejected, "reject", "申請の対象外", approver);
          expect(
            await tx.notification.findFirst({
              where: { resourceId: rejected, kind: "expense_rejected" },
            }),
          ).toMatchObject({ recipientId: requester.id, status: "pending" });
          await queueNotification(tx, {
            recipientId: owner.id,
            kind: "approval_requested",
            resourceId: "expense-fixture",
            eventKey: "expense-fixture:1",
          });
          const pending = new Date(Date.now() + 60_000);
          const batches = [];
          for (let count = 0; count < 4; count += 1) {
            const batch = await claimNotificationDelivery(tx, pending);
            if (!batch) break;
            batches.push(batch);
            await finishNotificationDelivery(tx, batch.id, pending, "sent");
          }
          expect(batches).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                paymentRequest: true,
                kind: "approval_requested",
                resourceIds: [request],
              }),
              expect.objectContaining({
                paymentRequest: false,
                kind: "approval_requested",
                resourceIds: ["expense-fixture"],
              }),
            ]),
          );
          const replacement = (
            await replaceDocument(
              tx,
              {
                id: documentId,
                reason: "架空の再発行",
                replacement: {
                  storageKey: `documents/2026/12/${newId()}.pdf`,
                  sha256: randomBytes(32).toString("hex"),
                  mime: "application/pdf",
                  byteSize: 2500,
                  originalName: "架空の再発行.pdf",
                  source: "upload",
                },
              },
              actor,
            )
          ).document.id;
          expect((await getPaymentRequest(tx, request, requester))?.documentId).toBe(replacement);
          const actions = await loadActionCenter(tx, invoiceDate, {
            expenseApprovalActorId: owner.id,
          });
          expect(
            actions.items.find((item) => item.key === `payment-request-approval:${request}`),
          ).toMatchObject({
            category: "payment",
            href: `/me/payment-requests/${request}?from=actions`,
          });
          expect(actions.items.some((item) => item.key === `document:${documentId}`)).toBe(false);
          const direct = {
            ...input,
            documentId: await invoice(),
            taxCategoryCode: "purchase_8r",
            accountId: refs.account("5100"),
            segmentId: refs.segment("corporate"),
            walletId: "",
          };
          await expect(
            registerPayable(tx, direct, { ...actor, invoiceNumber: "F001" }),
          ).rejects.toThrow("支払依頼");
          await expect(
            transitionPaymentRequest(tx, request, "approve", "", requester),
          ).rejects.toThrow("操作できません");
          await transitionPaymentRequest(tx, request, "approve", "", approver);
          const approved = await getPaymentRequest(tx, request, approver);
          expect(approved).toMatchObject({
            status: "payable",
            amount: 11_000n,
            invoiceNumber: "F001",
            taxCategoryCode: "purchase_8r",
          });
          const numberAudits = await tx.auditLog.findMany({
            where: { entity: "document", entityId: replacement, action: "document.update" },
            select: { before: true, after: true },
          });
          expect(numberAudits).toContainEqual({
            before: { evidenceNumber: null },
            after: { evidenceNumber: "F001" },
          });
          const posted = await registerPayable(tx, direct, { ...actor, invoiceNumber: "F002" });
          const lines = (entryId: string) =>
            tx.journalLine.findMany({
              where: { journalEntryId: entryId },
              orderBy: { lineNo: "asc" },
              select: {
                side: true,
                amount: true,
                taxAmount: true,
                taxCategoryCode: true,
                accountId: true,
                segmentId: true,
              },
            });
          expect(await lines(approved!.registrationEntryId!)).toEqual(await lines(posted.entry.id));
          const second = await attachPaymentRequestInvoice(tx, await invoice(), requester);
          await expect(
            savePaymentRequest(tx, second, { ...input, invoiceNumber: "F002" }, requester, true),
          ).rejects.toThrow("登録済み");
          await transitionPaymentRequest(tx, request, "void", "支払依頼を取り消します", approver);
          const cancellationNotice = await tx.notification.findFirst({
            where: { resourceId: request, kind: "expense_cancelled" },
            select: { recipientId: true, detail: true, eventKey: true },
          });
          expect(cancellationNotice).toMatchObject({
            recipientId: requester.id,
            detail: "支払依頼を取り消します",
          });
          expect(cancellationNotice?.eventKey).toContain(`payment_request:${request}:`);
          throw rollback;
        },
        { timeout: 15_000 },
      ),
    ).rejects.toBe(rollback);
  });
});
