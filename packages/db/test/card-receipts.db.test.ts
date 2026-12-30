import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  countActionEvidence,
  createUser,
  expenseEvidenceDetails,
  exportBackupSnapshot,
  exportExpenseReportCsv,
  getDocumentDetail,
  linkDocument,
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
  requireExpenseUpload,
  saveExpenseReport,
  saveExpenseWait,
  submitCardReceipt,
  toDbDate,
  transitionExpenseReport,
  undoExpenseWaitMatch,
  unlinkDocument,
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
          // Whatever its state, someone else's receipt answers like one that does not exist.
          const hidden = await photo(newId());
          await voidDocument(tx, { id: hidden.id, reason: "架空の無効" }, { actor: actor.email });
          for (const documentId of [other.id, hidden.id, newId()])
            await expect(submitCardReceipt(tx, { ...line, documentId }, actor)).rejects.toThrow(
              "提出できる領収書を選んでください",
            );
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
          const saveWait = (documentId: string) =>
            saveExpenseWait(
              tx,
              {
                requestId: randomUUID(),
                walletId: wallet.id,
                documentId,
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
                  documentId,
                },
              },
              { actor: actor.email },
            );
          const wait = await saveWait(document.id);
          await expect(withdrawCardReceipt(tx, id, actor)).rejects.toThrow();
          const settle = async (waitId: string) => {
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
            return registerExpenseWaitFromStatement(tx, waitId, statement.id, {
              actor: actor.email,
            });
          };
          await settle(wait.id);
          expect(await status()).toMatchObject({ label: "登録済み" });
          await undoExpenseWaitMatch(tx, wait.id, { actor: actor.email });
          expect(await status()).toMatchObject({ label: "提出済み", canWithdraw: false });
          await expect(withdrawCardReceipt(tx, id, actor)).rejects.toThrow();
          expect(await loadExpenseOverview(tx)).toEqual(before);
          expect(await exportExpenseReportCsv(tx, year.id)).not.toContain(line.description);
          expect(await tx.expenseClaim.count({ where: { documentId: document.id } })).toBe(0);
          // Recorded from 明細待ち, the number reaches the receipt; once linked, it stays submitted.
          const numbered = await photo(actor.id);
          const registrationNumber = `T9${"0".repeat(12)}`;
          const numberedId = await submitCardReceipt(
            tx,
            { ...line, documentId: numbered.id, registration: "registered", registrationNumber },
            actor,
          );
          const { entry } = await settle((await saveWait(numbered.id)).id);
          expect(await tx.document.findUniqueOrThrow({ where: { id: numbered.id } })).toMatchObject(
            { invoiceRegistrationNumber: registrationNumber },
          );
          const linked = await photo(actor.id);
          const linkedId = await submitCardReceipt(tx, { ...line, documentId: linked.id }, actor);
          const link = { documentId: linked.id, kind: "journal_entry" as const, id: entry.id };
          await linkDocument(tx, link, { actor: actor.email });
          await unlinkDocument(tx, link, { actor: actor.email });
          const listed = await listCardReceipts(tx, actor);
          expect(listed.find((row) => row.id === numberedId)?.label).toBe("登録済み");
          expect(listed.find((row) => row.id === linkedId)).toMatchObject({
            label: "提出済み",
            canWithdraw: false,
          });
          await expect(withdrawCardReceipt(tx, linkedId, actor)).rejects.toThrow("取り下げ");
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
          await tx.employee.update({ where: { id: retired.id }, data: { leftOn: null } });
          const { id: staffId, email } = await createUser(
            tx,
            {
              email: "card-receipt@example.com",
              role: "employee",
              employeeId: retired.id,
              managerId: owner.id,
            },
            { actor: owner.email },
          );
          const staff = { id: staffId, email, role: "employee" as const };
          const request = { title: "架空の申請", lines: [] };
          const underway = await saveExpenseReport(tx, request, staff);
          const returned = await saveExpenseReport(
            tx,
            { ...request, lines: [{ ...line, documentId: null }] },
            staff,
          );
          await transitionExpenseReport(tx, returned, "submit", "", staff);
          await requireExpenseUpload(tx, staff);
          await tx.company.update({
            where: { id: company.id },
            data: { expenseRequestsEnabled: false },
          });
          const off = "経費の申請を利用できません";
          for (const refused of [
            () => saveExpenseReport(tx, request, staff),
            () => saveExpenseReport(tx, { ...request, id: underway }, staff),
            () => transitionExpenseReport(tx, underway, "submit", "", staff),
            () => requireExpenseUpload(tx, staff),
          ])
            await expect(refused()).rejects.toThrow(off);
          // What was submitted before can still be returned, corrected and submitted again.
          await transitionExpenseReport(tx, returned, "return", "架空の訂正", actor);
          await requireExpenseUpload(tx, staff);
          await saveExpenseReport(
            tx,
            { ...request, id: returned, lines: [{ ...line, documentId: null, amount: "1300" }] },
            staff,
          );
          await transitionExpenseReport(tx, returned, "submit", "", staff);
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
