import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  countActionEvidence,
  expenseEvidenceDetails,
  exportBackupSnapshot,
  exportExpenseReportCsv,
  getDocumentDetail,
  listCardReceipts,
  listExpenseItems,
  loadCardReceiptDefaults,
  loadExpenseOverview,
  loadExpenseReadings,
  needsEntryForm,
  newId,
  registerDocument,
  registerExpenseWaitFromStatement,
  replaceDocument,
  saveExpenseReport,
  saveExpenseWait,
  submitCardReceipt,
  toDbDate,
  undoExpenseWaitMatch,
  voidDocument,
  withdrawCardReceipt,
} from "../src";
import { backupTableSpecs, readSnapshotTables, type BackupSnapshot } from "../src/backup";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

describe.skipIf(!hasTestDatabase)("card receipts", () => {
  it("keeps the submission apart from reimbursement and follows the actual posting", async () => {
    const rollback = new Error("rollback");
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          const owner = await tx.user.findFirstOrThrow({
            where: { role: "owner", isActive: true },
          });
          const actor = { id: owner.id, role: owner.role, email: owner.email };
          const company = await tx.company.findFirstOrThrow();
          await tx.company.update({
            where: { id: company.id },
            data: { expenseRequestsEnabled: true, payablesEnabled: false },
          });
          const refs = await seededRefs(tx);
          const year = await createFiscalYear(tx, {
            no: 524,
            startDate: "2181-04-01",
            endDate: "2182-03-31",
            tax: { consumptionTax: "general", accountingMethod: "tax_inclusive" },
          });
          const spentOn = "2181-05-01" as const;
          const item = (await listExpenseItems(tx)).find((row) => row.transportDefault)!;
          const wallet = await tx.wallet.findFirstOrThrow({
            where: { kind: "card", isActive: true },
          });
          await tx.wallet.updateMany({
            where: { kind: "card", id: { not: wallet.id } },
            data: { isActive: false },
          });
          const photo = async (uploader?: string) =>
            (
              await registerDocument(
                tx,
                {
                  kind: "receipt",
                  source: "upload",
                  mime: "image/jpeg",
                  storageKey: "documents/" + newId() + ".jpg",
                  byteSize: 10,
                  sha256: randomBytes(32).toString("hex"),
                  originalName: "架空.jpg",
                },
                { actor: actor.email, expenseUploaderId: uploader, staging: "staged" },
              )
            ).document;
          const document = await photo(actor.id);
          const other = await photo(newId());
          const companyPhoto = await photo();
          expect(
            await loadExpenseReadings(tx, [other.id, companyPhoto.id, newId()], actor),
          ).toEqual([]);
          await expect(
            loadExpenseReadings(tx, Array<string>(21).fill(document.id), actor),
          ).rejects.toThrow();
          await tx.user.update({ where: { id: actor.id }, data: { isActive: false } });
          await expect(loadExpenseReadings(tx, [document.id], actor)).rejects.toThrow();
          await tx.user.update({ where: { id: actor.id }, data: { isActive: true } });
          const retired = await tx.employee.create({
            data: {
              id: newId(),
              name: "架空の退職者",
              kind: "employee",
              birthDate: new Date("1998-01-01"),
              leftOn: new Date("2025-01-01"),
              basePay: 0n,
              employmentInsured: false,
              socialInsured: false,
              taxColumn: "kou",
            },
          });
          await tx.user.update({ where: { id: actor.id }, data: { employeeId: retired.id } });
          await expect(loadExpenseReadings(tx, [document.id], actor)).rejects.toThrow();
          await tx.user.update({ where: { id: actor.id }, data: { employeeId: owner.employeeId } });
          const before = await loadExpenseOverview(tx);

          const line = {
            itemId: item.id,
            spentOn,
            amount: "1320",
            description: "架空の店",
            documentId: document.id,
            registration: "none",
            taxRate: "8",
          };
          const submit = () => submitCardReceipt(tx, line, actor);
          const attached = await photo();
          await saveExpenseReport(
            tx,
            { title: "架空の下書き", lines: [{ ...line, documentId: attached.id }] },
            actor,
          );
          expect(await loadExpenseReadings(tx, [attached.id], actor)).toEqual([
            { id: attached.id, state: "manual" },
          ]);
          await expect(
            submitCardReceipt(tx, { ...line, documentId: attached.id }, actor),
          ).rejects.toThrow();
          await tx.document.update({
            where: { id: document.id },
            data: { autoReadQueuedAt: new Date() },
          });
          expect(await loadExpenseReadings(tx, [document.id], actor)).toEqual([
            { id: document.id, state: "reading" },
          ]);
          const count = await countActionEvidence(tx);
          const id = await submit();
          expect(await countActionEvidence(tx)).toBe(count + 1);
          expect(await tx.document.findUniqueOrThrow({ where: { id: document.id } })).toMatchObject(
            { staging: "keeping" },
          );
          await expect(submit()).rejects.toThrow();
          await expect(
            saveExpenseReport(tx, { title: "架空の申請", lines: [line] }, actor),
          ).rejects.toThrow();
          const status = async () =>
            (await listCardReceipts(tx, actor)).find((row) => row.id === id);
          expect(await status()).toMatchObject({ label: "提出済み", canWithdraw: true });
          const defaults = async () =>
            (await loadCardReceiptDefaults(tx, [document.id])).get(document.id)!;
          const card = await defaults();
          expect(card).toMatchObject({
            accountId: item.accountId,
            walletId: wallet.id,
            taxCategoryCode: "purchase_8r_ni",
          });
          const detail = (await getDocumentDetail(tx, document.id))!;
          const reading = {
            status: "proposed",
            rows: [
              { field: "amount", proposed: "99", defaultChecked: true },
              { field: "partner", proposedLabel: "架空の発行者", defaultChecked: true },
            ],
            suggestedAccountId: "other",
            rates: [{}],
            issues: [{ code: "currency" }],
          } as unknown as NonNullable<Parameters<typeof expenseEvidenceDetails>[1]>;
          const draft = expenseEvidenceDetails(detail, reading, card);
          expect(needsEntryForm(reading, card)).toBe(false);
          expect(needsEntryForm(reading)).toBe(true);
          expect(
            needsEntryForm({ ...reading, rates: [...reading.rates, ...reading.rates] }, card),
          ).toBe(true);
          expect(expenseEvidenceDetails(detail, null, card).partner).toEqual({
            kind: "candidate",
            name: line.description,
          });
          expect(
            expenseEvidenceDetails(
              { ...detail, invoiceRegistrationNumber: "架空の番号" },
              reading,
              card,
            ),
          ).toMatchObject({ registrationNumberPresent: true, taxCategoryCode: undefined });
          await expect(
            replaceDocument(
              tx,
              {
                id: document.id,
                reason: "架空の撮り直し",
                replacement: {
                  source: "upload",
                  mime: "image/jpeg",
                  storageKey: "documents/" + newId() + ".jpg",
                  byteSize: 10,
                  sha256: randomBytes(32).toString("hex"),
                },
              },
              { actor: actor.email },
            ),
          ).rejects.toThrow("差し替えられません");
          expect(draft).toMatchObject({
            date: spentOn,
            amount: 1320n,
            note: line.description,
            partner: { kind: "candidate", name: "架空の発行者" },
            suggestedAccountId: item.accountId,
            taxCategoryCode: "purchase_8r_ni",
          });
          await tx.account.update({ where: { id: item.accountId }, data: { isActive: false } });
          expect((await defaults()).accountId).toBeUndefined();
          await tx.account.update({ where: { id: item.accountId }, data: { isActive: true } });
          const wait = await saveExpenseWait(
            tx,
            {
              requestId: randomUUID(),
              walletId: wallet.id,
              documentId: document.id,
              form: {
                type: "expense",
                entryDate: spentOn,
                amount: line.amount,
                description: line.description,
                timing: "settled",
                counterpart: "wallet:" + wallet.id,
                accountId: item.accountId,
                taxCategoryCode: card.taxCategoryCode,
                segmentId: refs.segment("corporate"),
                partnerId: "",
                memoTagIds: [],
                detailLines: [],
                documentId: document.id,
              },
            },
            { actor: actor.email },
          );
          await expect(withdrawCardReceipt(tx, id, actor)).rejects.toThrow();
          const statement = await tx.walletTransaction.create({
            data: {
              id: newId(),
              walletId: wallet.id,
              txnDate: toDbDate(spentOn),
              amount: -1320n,
              descriptionRaw: "架空の決済",
              counterpartyRaw: line.description,
              externalId: newId(),
            },
          });
          await registerExpenseWaitFromStatement(tx, wait.id, statement.id, { actor: actor.email });
          expect(await status()).toMatchObject({ label: "登録済み" });
          await undoExpenseWaitMatch(tx, wait.id, { actor: actor.email });
          expect(await status()).toMatchObject({ label: "提出済み", canWithdraw: false });
          await expect(withdrawCardReceipt(tx, id, actor)).rejects.toThrow();
          expect(await loadExpenseOverview(tx)).toEqual(before);
          expect(await exportExpenseReportCsv(tx, year.id)).not.toContain(line.description);
          expect(await tx.expenseClaim.count({ where: { documentId: document.id } })).toBe(0);
          const second = await photo(actor.id);
          const secondId = await submitCardReceipt(tx, { ...line, documentId: second.id }, actor);
          await withdrawCardReceipt(tx, secondId, actor);
          expect(await tx.document.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({
            status: "inbox",
          });
          const again = await submitCardReceipt(tx, { ...line, documentId: second.id }, actor);
          await voidDocument(tx, { id: second.id, reason: "架空の無効" }, { actor: actor.email });
          expect((await listCardReceipts(tx, actor)).find((row) => row.id === again)?.label).toBe(
            "対象外",
          );
          const snapshot = await exportBackupSnapshot(tx);
          const restored = readSnapshotTables(
            JSON.parse(JSON.stringify(snapshot)) as BackupSnapshot,
            backupTableSpecs(),
          ).get("card_receipt");
          for (const receiptId of [id, secondId, again])
            expect(restored?.find((row) => row.id === receiptId)).toEqual(
              await tx.cardReceipt.findUniqueOrThrow({ where: { id: receiptId } }),
            );
          await tx.company.update({
            where: { id: company.id },
            data: { expenseRequestsEnabled: false },
          });
          await expect(
            submitCardReceipt(tx, { ...line, documentId: (await photo(actor.id)).id }, actor),
          ).rejects.toThrow();
          throw rollback;
        },
        { timeout: 30000 },
      ),
    ).rejects.toBe(rollback);
  });
});
