// Requires features: books
import { createHash } from "node:crypto";
import type { ProviderInput } from "@niho-finance/reader";
import { describe, expect, it, vi } from "vitest";
import {
  confirmEvidenceCorrespondence,
  findReadingDuplicates,
  listMonthlyReviewItems,
  loadActionCenter,
  loadDocumentPayableStatus,
  loadEvidenceCorrespondence,
  loadPayableFormOptions,
  loadMonthlyReview,
  newId,
  performDocumentReading,
  postSimpleEntry,
  setExpenseEvidenceDecision,
  setEmailAttachmentDisposition,
  toDbDate,
  UNCLASSIFIED_ATTACHMENT_WHERE,
} from "../src";
import { lockAvailableEvidence } from "../src/entries";
import { attachEmailDocument, separateEmailAttachments } from "../src/document-email";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs } from "./support/refs";

const today = "2026-12-15";
const actor = "reader-test@example.com";
const rollback = new Error("rollback");
const receipt = {
  documentType: "receipt",
  legible: true,
  issuerName: "架空通信株式会社",
  recipientName: null,
  registrationNumber: null,
  transactionDate: "2026-12-10",
  totalAmount: 1_100,
  currency: "JPY",
  rates: [],
  description: null,
  role: "transaction",
};
const invoice = { ...receipt, documentType: "invoice", dueDate: "2026-12-23" };

async function document(
  tx: Tx,
  options: { email?: boolean; domain?: string; text?: string; original?: boolean } = {},
) {
  const id = newId();
  const {
    email = true,
    domain = "seller.example",
    text = "架空メール本文",
    original = false,
  } = options;
  const sha256 = createHash("sha256").update(id).digest("hex");
  await tx.document.create({
    data: {
      id,
      sha256,
      storageKey: id,
      status: "inbox",
      kind: email ? "other" : "receipt",
      source: email ? "email" : "upload",
      mime: email ? "message/rfc822" : "application/pdf",
      byteSize: 4,
      uploadedBy: actor,
    },
  });
  if (email)
    await tx.documentEmail.create({
      data: {
        documentId: id,
        messageKey: sha256,
        subject: "架空の通知",
        previewText: text,
        senderDomain: domain,
        receivedOn: toDbDate(today),
        linkDomains: original ? ["original.example"] : [],
        readAsMessage: true,
        needsOriginal: original,
      },
    });
  return id;
}

async function record(tx: Tx, id: string, raw: object) {
  const read = vi.fn((_input: ProviderInput) =>
    Promise.resolve({
      raw,
      usage: { inputTokens: 20, outputTokens: 20 },
    }),
  );
  const readFile = vi.fn((_key: string) => Promise.resolve(new Uint8Array([1, 2, 3, 4])));
  await performDocumentReading(
    tx,
    {
      today,
      reader: { provider: "recorded", model: "synthetic", read },
      readFile,
      registry: null,
    },
    { documentId: id },
    { actor },
  );
  return { read, readFile };
}

function fixture(run: (tx: Tx) => Promise<void>) {
  return expect(
    testPrisma().$transaction(
      async (tx) => {
        await run(tx);
        throw rollback;
      },
      { timeout: 60_000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("evidence email reading and addressees", () => {
  it("keeps the original mail when its attachments are released for manual recording", () =>
    fixture(async (tx) => {
      const mail = await document(tx);
      const file = await document(tx, { email: false });
      await attachEmailDocument(tx, mail, file, actor);
      await expect(lockAvailableEvidence(tx, file)).rejects.toThrow("代表の証憑");

      await separateEmailAttachments(tx, mail, actor);
      await separateEmailAttachments(tx, mail, actor);
      await expect(lockAvailableEvidence(tx, file)).resolves.toBeUndefined();
      expect(await tx.documentEmail.findUnique({ where: { documentId: mail } })).toMatchObject({
        readAsMessage: false,
      });
      expect(
        await tx.documentEmailAttachment.count({ where: { emailId: mail, documentId: file } }),
      ).toBe(1);
      expect(
        await tx.auditLog.count({
          where: { entityId: mail, action: "document.email_attachments_separated" },
        }),
      ).toBe(1);
    }));

  it("excludes a read split original from matching and duplicate checks for its child", () =>
    fixture(async (tx) => {
      const parent = await document(tx, { email: false });
      const reading = { ...receipt, documentNumber: "SPLIT-001" };
      await record(tx, parent, reading);
      const child = await document(tx, { email: false });
      await tx.document.update({ where: { id: child }, data: { splitParentId: parent } });
      await record(tx, child, reading);
      expect(await tx.document.findUniqueOrThrow({ where: { id: child } })).toMatchObject({
        relatedEvidenceId: null,
        evidenceDisposition: null,
      });
      await expect(lockAvailableEvidence(tx, child)).resolves.toBeUndefined();
      expect(
        await findReadingDuplicates(tx, {
          documentId: child,
          txnDate: "2026-12-10",
          amount: 1100n,
          registrationNumber: null,
          issuerName: receipt.issuerName,
        }),
      ).toEqual([]);
      const another = await document(tx, { email: false });
      await record(tx, another, reading);
      expect(await tx.document.findUniqueOrThrow({ where: { id: another } })).toMatchObject({
        relatedEvidenceId: child,
      });
    }));

  it("checks a stored reading amount even before the PDF fields are saved", () =>
    fixture(async (tx) => {
      const pdf = await document(tx, { email: false });
      await record(tx, pdf, { ...invoice, documentNumber: "PDF-050" });
      expect(await tx.document.findUnique({ where: { id: pdf } })).toMatchObject({ amount: null });

      const mail = await document(tx);
      await record(tx, mail, { ...receipt, referencedNumber: "PDF-050", totalAmount: 2_200 });
      expect(await loadEvidenceCorrespondence(tx, mail)).toMatchObject({
        evidenceDisposition: "number_conflict",
        parent: null,
        candidates: [expect.objectContaining({ id: pdf, amount: 1100n })],
      });
    }));

  it("classifies every attachment once, groups one transaction and keeps paid and manual values safe", () =>
    fixture(async (tx) => {
      const root = await document(tx);
      const invoiceFile = await document(tx, { email: false });
      const receiptFile = await document(tx, { email: false });
      const sealFile = await document(tx, { email: false });
      const termsFile = await document(tx, { email: false });
      for (const id of [invoiceFile, receiptFile, sealFile, termsFile])
        await attachEmailDocument(tx, root, id, actor);
      await tx.document.update({
        where: { id: receiptFile },
        data: {
          txnDate: toDbDate("2026-12-01"),
          amount: 999n,
          partnerName: "利用者が確認した架空商店",
        },
      });
      const combined = {
        role: "transaction",
        attachments: [
          {
            fileId: invoiceFile,
            type: "invoice",
            confidence: "high",
            reason: "請求額と支払期限がある",
            transactionGroup: "purchase-1",
          },
          {
            fileId: receiptFile,
            type: "receipt",
            confidence: "high",
            reason: "同じ請求番号の領収書",
            transactionGroup: "purchase-1",
          },
          {
            fileId: sealFile,
            type: "non_transaction",
            confidence: "high",
            reason: "購入した印影データ",
            transactionGroup: null,
          },
          {
            fileId: termsFile,
            type: "non_transaction",
            confidence: "high",
            reason: "利用規約",
            transactionGroup: null,
          },
        ],
        transactions: [
          {
            groupId: "purchase-1",
            primaryFileId: receiptFile,
            paid: true,
            reading: {
              ...receipt,
              documentNumber: "R-175",
              referencedNumber: "I-175",
            },
          },
        ],
      };
      const waiting = () =>
        tx.documentEmailAttachment.count({
          where: { emailId: root, ...UNCLASSIFIED_ATTACHMENT_WHERE },
        });
      expect(await waiting()).toBe(4);
      const calls = await record(tx, root, combined);
      expect(calls.read).toHaveBeenCalledTimes(1);
      expect(calls.read.mock.calls[0]?.[0].email?.files).toHaveLength(4);
      expect(await waiting()).toBe(0);
      await expect(lockAvailableEvidence(tx, receiptFile)).resolves.toBeUndefined();

      const joins = await tx.documentEmailAttachment.findMany({
        where: { emailId: root },
        orderBy: { documentId: "asc" },
      });
      expect(joins.find(({ documentId }) => documentId === receiptFile)).toMatchObject({
        disposition: "evidence",
        primary: true,
        paid: true,
        transactionGroup: "purchase-1",
      });
      expect(joins.find(({ documentId }) => documentId === sealFile)).toMatchObject({
        disposition: "other",
        type: "non_transaction",
      });
      expect(await tx.document.findUniqueOrThrow({ where: { id: invoiceFile } })).toMatchObject({
        relatedEvidenceId: receiptFile,
      });
      await tx.document.update({
        where: { id: invoiceFile },
        data: {
          txnDate: toDbDate("2026-12-10"),
          amount: 1100n,
          partnerName: receipt.issuerName,
        },
      });
      const duplicates = await findReadingDuplicates(tx, {
        documentId: receiptFile,
        txnDate: "2026-12-10",
        amount: 1100n,
        registrationNumber: null,
        issuerName: receipt.issuerName,
      });
      expect(duplicates.some(({ documentId }) => documentId === invoiceFile)).toBe(false);
      expect(await tx.document.findUniqueOrThrow({ where: { id: receiptFile } })).toMatchObject({
        txnDate: toDbDate("2026-12-01"),
        amount: 999n,
        partnerName: "利用者が確認した架空商店",
      });
      const work = (await loadActionCenter(tx, today)).items.filter(({ documentId }) =>
        [root, invoiceFile, receiptFile, sealFile, termsFile].includes(documentId ?? ""),
      );
      expect(work.map(({ documentId }) => documentId)).toEqual([receiptFile]);
      expect(work[0]).toMatchObject({ canRecordReceipt: true });
      expect((await loadDocumentPayableStatus(tx, receiptFile))?.canRegister).toBe(false);

      await expect(lockAvailableEvidence(tx, sealFile)).rejects.toThrow("証憑として確認");
      await expect(
        setEmailAttachmentDisposition(
          tx,
          {
            documentIds: [sealFile, termsFile],
            disposition: "evidence",
            reason: "証憑として確認",
          },
          actor,
        ),
      ).rejects.toThrow("一覧を確認");
      await setEmailAttachmentDisposition(
        tx,
        {
          documentIds: [sealFile, termsFile],
          confirmedDocumentIds: [termsFile, sealFile],
          disposition: "evidence",
          reason: "証憑として確認",
        },
        actor,
      );
      expect(
        await tx.auditLog.count({
          where: { entityId: sealFile, action: "document.email_attachment_review" },
        }),
      ).toBeGreaterThan(0);
      await expect(lockAvailableEvidence(tx, sealFile)).resolves.toBeUndefined();
      await record(tx, root, combined);
      expect(
        await tx.documentEmailAttachment.findUniqueOrThrow({
          where: { emailId_documentId: { emailId: root, documentId: receiptFile } },
        }),
      ).toMatchObject({ disposition: "evidence" });
      expect(
        await tx.documentEmailAttachment.findUniqueOrThrow({
          where: { emailId_documentId: { emailId: root, documentId: sealFile } },
        }),
      ).toMatchObject({ disposition: "evidence", reviewedByUser: true });

      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
      const refs = await seededRefs(tx);
      const entry = await postSimpleEntry(
        tx,
        {
          documentId: receiptFile,
          type: "expense",
          amount: "999",
          counterpart: `wallet:${wallet.id}`,
          accountId: refs.account("5325"),
          segmentId: refs.segment("corporate"),
          taxCategoryCode: "purchase_10",
          entryDate: "2026-12-01",
          description: "架空の商品代",
        },
        { actor },
      );
      expect(
        await tx.documentLink.count({
          where: { documentId: { in: [receiptFile, invoiceFile] }, journalEntryId: entry.id },
        }),
      ).toBe(2);
      expect(
        await tx.documentLink.count({
          where: { documentId: { in: [sealFile, termsFile] }, journalEntryId: entry.id },
        }),
      ).toBe(0);
      await expect(
        setEmailAttachmentDisposition(
          tx,
          { documentIds: [receiptFile], disposition: "other", reason: "誤分類" },
          actor,
        ),
      ).rejects.toThrow("紐づいている");
    }));

  it("keeps an already posted or manually completed file visible for review", () =>
    fixture(async (tx) => {
      const root = await document(tx);
      const posted = await document(tx, { email: false });
      const manual = await document(tx, { email: false });
      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
      const refs = await seededRefs(tx);
      const entry = await postSimpleEntry(
        tx,
        {
          documentId: posted,
          type: "expense",
          amount: "1100",
          counterpart: `wallet:${wallet.id}`,
          accountId: refs.account("5325"),
          segmentId: refs.segment("corporate"),
          taxCategoryCode: "purchase_10",
          entryDate: "2026-12-10",
          description: "架空の経費",
        },
        { actor },
      );
      await tx.document.update({ where: { id: manual }, data: { note: "確認済みの架空の書類" } });
      for (const id of [posted, manual]) await attachEmailDocument(tx, root, id, actor);
      await record(tx, root, {
        role: "non_transaction",
        transactions: [],
        attachments: [posted, manual].map((fileId) => ({
          fileId,
          type: "non_transaction",
          confidence: "high",
          reason: "規約と判定",
          transactionGroup: null,
        })),
      });
      expect(
        await tx.documentEmailAttachment.findMany({
          where: { emailId: root },
          select: { disposition: true },
        }),
      ).toEqual([{ disposition: "review" }, { disposition: "review" }]);
      expect(
        await tx.documentLink.count({ where: { documentId: posted, journalEntryId: entry.id } }),
      ).toBe(1);
      expect(await tx.document.findUniqueOrThrow({ where: { id: manual } })).toMatchObject({
        note: "確認済みの架空の書類",
      });
    }));

  it("keeps uncertain non-evidence reviewable and different groups separate", () =>
    fixture(async (tx) => {
      const root = await document(tx);
      const first = await document(tx, { email: false });
      const second = await document(tx, { email: false });
      const signature = await document(tx, { email: false });
      const ambiguous = await document(tx, { email: false });
      for (const id of [first, second, signature, ambiguous])
        await attachEmailDocument(tx, root, id, actor);
      await record(tx, root, {
        role: "transaction",
        attachments: [
          {
            fileId: first,
            type: "receipt",
            confidence: "high",
            reason: "1 件目の領収書",
            transactionGroup: "g1",
          },
          {
            fileId: second,
            type: "receipt",
            confidence: "high",
            reason: "2 件目の領収書",
            transactionGroup: "g2",
          },
          {
            fileId: signature,
            type: "non_transaction",
            confidence: "high",
            reason: "署名画像だけ",
            transactionGroup: null,
          },
          {
            fileId: ambiguous,
            type: "non_transaction",
            confidence: "low",
            reason: "署名画像か取引書類か不確実",
            transactionGroup: null,
          },
        ],
        transactions: [
          { groupId: "g1", primaryFileId: first, paid: true, reading: receipt },
          { groupId: "g2", primaryFileId: second, paid: true, reading: receipt },
        ],
      });
      const items = (await loadActionCenter(tx, today)).items.filter(({ documentId }) =>
        [first, second, signature, ambiguous].includes(documentId ?? ""),
      );
      expect(items).toHaveLength(3);
      expect(items.some(({ documentId }) => documentId === signature)).toBe(false);
      expect(items.find(({ documentId }) => documentId === ambiguous)).toMatchObject({
        status: "証憑ではないかもしれません",
      });
      const secondExtraction = await tx.document.findUniqueOrThrow({
        where: { id: second },
        select: { extraction: true },
      });
      expect(JSON.stringify(secondExtraction.extraction)).toContain('"duplicate"');
    }));

  it("asks to link a receipt whose payment is registered instead of recording it again", () =>
    fixture(async (tx) => {
      const mail = await document(tx);
      await record(tx, mail, receipt);
      const item = async () =>
        (await loadActionCenter(tx, today)).items.find(({ documentId }) => documentId === mail);
      expect(await item()).toMatchObject({ canRecordReceipt: true });
      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
      const refs = await seededRefs(tx);
      await postSimpleEntry(
        tx,
        {
          type: "expense",
          amount: "1100",
          counterpart: `wallet:${wallet.id}`,
          accountId: refs.account("5325"),
          segmentId: refs.segment("corporate"),
          taxCategoryCode: "purchase_10",
          entryDate: "2026-12-12",
          description: "架空の通信費",
        },
        { actor },
      );
      expect(await item()).toMatchObject({
        canRecordReceipt: false,
        status: "登録済みの取引の候補を確認",
        label: "証憑を確認",
      });
    }));

  it("reads body fields without accessing links and keeps a recorded transaction on original wait", () =>
    fixture(async (tx) => {
      const mail = await document(tx, {
        original: true,
        text: "写真付き原本 https://original.example/document",
      });
      const fetched = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("unexpected request"));
      let calls;
      try {
        calls = await record(tx, mail, {
          ...invoice,
          role: "original_link",
          documentNumber: "N-12",
          originalDueDate: "2026-12-19",
        });
        expect(fetched).not.toHaveBeenCalled();
      } finally {
        fetched.mockRestore();
      }
      expect(calls.readFile).not.toHaveBeenCalled();
      expect(calls.read.mock.calls[0]?.[0].email?.files).toEqual([]);
      expect(calls.read.mock.calls[0]?.[0].email?.text).toContain("写真付き原本 （リンク）");
      expect(calls.read.mock.calls[0]?.[0].email?.text).not.toContain("https://");
      expect(
        (await loadActionCenter(tx, today)).items.find(({ documentId }) => documentId === mail),
      ).toMatchObject({
        kind: "receivedInvoice",
        amount: -1100n,
        label: "支払予定を登録",
        dueDate: "2026-12-23",
      });
      const originals = await listMonthlyReviewItems(
        tx,
        "originals",
        "2026-12-01",
        "2026-12-31",
        1,
      );
      expect(originals.rows.find(({ id }) => id === mail)?.detail).toContain("2026-12-19");
      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "cash" } });
      const refs = await seededRefs(tx);
      const entry = await postSimpleEntry(
        tx,
        {
          documentId: mail,
          type: "expense",
          amount: "1100",
          counterpart: `wallet:${wallet.id}`,
          accountId: refs.account("5325"),
          segmentId: refs.segment("corporate"),
          taxCategoryCode: "purchase_10",
          entryDate: receipt.transactionDate,
          description: "架空の通信費",
        },
        { actor },
      );
      expect((await loadMonthlyReview(tx, "2026-12-01", "2026-12-31", today)).originals).toBe(
        originals.total,
      );
      const original = await document(tx, { email: false });
      await attachEmailDocument(tx, mail, original, actor);
      expect(
        await tx.documentLink.count({ where: { documentId: original, journalEntryId: entry.id } }),
      ).toBe(1);
      expect((await loadMonthlyReview(tx, "2026-12-01", "2026-12-31", today)).originals).toBe(
        originals.total - 1,
      );
    }));

  it("links reminders by older document number and keeps different issuers, conflicts and guesses separate", () =>
    fixture(async (tx) => {
      const old = await document(tx);
      await record(tx, old, {
        ...invoice,
        transactionDate: "2026-11-30",
        documentNumber: "Ｎ－０１２",
      });
      const latest = await document(tx);
      await record(tx, latest, {
        ...invoice,
        transactionDate: "2026-12-12",
        documentNumber: "N-013",
      });
      const reminder = await document(tx);
      await record(tx, reminder, { ...invoice, role: "reminder", referencedNumber: "No. N-012" });
      expect((await loadEvidenceCorrespondence(tx, reminder))?.parent?.id).toBe(old);
      const foreign = await document(tx);
      await record(tx, foreign, {
        ...invoice,
        issuerName: "架空印刷会社",
        documentNumber: "N-012",
      });
      expect((await loadEvidenceCorrespondence(tx, foreign))?.parent).toBeNull();
      const unmatched = await document(tx);
      await record(tx, unmatched, { ...invoice, role: "reminder", referencedNumber: "N-999" });
      expect(
        (await loadActionCenter(tx, today)).items.find(({ documentId }) => documentId === unmatched)
          ?.status,
      ).toContain("督促");
      const amended = await document(tx);
      await record(tx, amended, { ...invoice, documentNumber: "#N-012", totalAmount: 2200 });
      expect((await loadEvidenceCorrespondence(tx, amended))?.evidenceDisposition).toBe(
        "number_conflict",
      );
      const noNumber = await document(tx);
      await record(tx, noNumber, { ...receipt, transactionDate: "2026-12-13" });
      const result = await loadEvidenceCorrespondence(tx, noNumber);
      expect(result?.parent).toBeNull();
      expect(result?.candidates.map(({ id }) => id)).toContain(old);
      await confirmEvidenceCorrespondence(tx, noNumber, old, actor);
      expect((await loadEvidenceCorrespondence(tx, noNumber))?.parent?.id).toBe(old);
      expect(await tx.document.findUnique({ where: { id: old } })).toMatchObject({
        kind: "receipt",
      });
      expect(
        (await loadActionCenter(tx, today)).items.find(({ documentId }) => documentId === old)
          ?.label,
      ).not.toBe("未払として登録");
      expect(await loadDocumentPayableStatus(tx, old)).toMatchObject({ canRegister: false });
      expect((await loadPayableFormOptions(tx, { documentId: old })).document?.problem).toContain(
        "領収書で支払を確認済み",
      );
      const agentBill = await document(tx);
      await record(tx, agentBill, {
        ...invoice,
        numberIssuerName: "架空請求代行株式会社",
        documentNumber: "N-012",
      });
      expect((await loadEvidenceCorrespondence(tx, agentBill))?.parent).toBeNull();
      const agentReceipt = await document(tx);
      await record(tx, agentReceipt, {
        ...receipt,
        numberIssuerName: "架空請求代行株式会社",
        referencedNumber: "N-012",
        documentNumber: "R-400",
      });
      expect((await loadEvidenceCorrespondence(tx, agentReceipt))?.parent?.id).toBe(agentBill);
      const resend = await document(tx);
      await record(tx, resend, {
        ...receipt,
        numberIssuerName: "架空請求代行株式会社",
        documentNumber: "R-400",
      });
      expect((await loadEvidenceCorrespondence(tx, resend))?.parent?.id).toBe(agentBill);
    }));

  it("reads a same-transaction mail once and separates body receipts, link notices and non-expenses", () =>
    fixture(async (tx) => {
      const own = await tx.company.findFirstOrThrow({
        select: { name: true, invoiceRegistrationNumber: true },
      });
      const cases = [
        { raw: receipt, expected: null, shown: true },
        { raw: { ...receipt, recipientName: "上様" }, expected: null, shown: true },
        { raw: { ...invoice, issuerName: own.name }, expected: "outgoing", shown: false },
        {
          raw: { ...invoice, recipientName: "別の架空株式会社 御中" },
          expected: "other_recipient",
          shown: true,
        },
        { raw: { ...receipt, role: "incoming_statement" }, expected: "settlement", shown: false },
        { raw: { ...invoice, role: "non_transaction" }, expected: "non_transaction", shown: false },
      ] as const;
      const ids = [];
      for (const scenario of cases) {
        const id = await document(tx);
        ids.push({ id, ...scenario });
        await record(tx, id, scenario.raw);
        expect((await loadEvidenceCorrespondence(tx, id))?.evidenceDisposition).toBe(
          scenario.expected,
        );
      }
      const root = await document(tx);
      const first = await document(tx, { email: false });
      const second = await document(tx, { email: false });
      await attachEmailDocument(tx, root, first, actor);
      await attachEmailDocument(tx, root, second, actor);
      const read = await record(tx, root, { ...receipt, referencedNumber: "INV-2026" });
      expect(read.read).toHaveBeenCalledTimes(1);
      expect(read.read.mock.calls[0]?.[0].email?.files).toHaveLength(2);
      const notice = await document(tx, { original: true, text: "https://original.example/login" });
      await record(tx, notice, {
        ...invoice,
        documentType: "other",
        transactionDate: null,
        totalAmount: null,
        role: "original_link",
      });
      const work = (await loadActionCenter(tx, today)).items;
      for (const { id, shown } of ids)
        expect(work.some(({ documentId }) => documentId === id)).toBe(shown);
      expect(
        work.filter(({ documentId }) => [root, first, second].includes(documentId ?? "")),
      ).toHaveLength(1);
      expect(work.find(({ documentId }) => documentId === notice)?.label).toBe("原本を確認");
      const other = ids.find(({ expected }) => expected === "other_recipient")!.id;
      expect(
        await tx.auditLog.findFirst({ where: { entityId: other, action: "document.read" } }),
      ).toMatchObject({
        before: { kind: "other", disposition: null },
        after: { kind: "invoice_in", disposition: "other_recipient" },
      });
      await expect(lockAvailableEvidence(tx, other)).rejects.toThrow("宛名が会社ではありません");
      await setExpenseEvidenceDecision(
        tx,
        other,
        { decision: true, reason: "架空の会社負担を確認" },
        actor,
      );
      await expect(lockAvailableEvidence(tx, other)).resolves.toBeUndefined();
      await setExpenseEvidenceDecision(
        tx,
        other,
        { decision: null, reason: "宛名を再確認" },
        actor,
      );
      await expect(lockAvailableEvidence(tx, other)).rejects.toThrow("宛名が会社ではありません");
      expect(
        await tx.documentLink.count({ where: { documentId: { in: ids.map(({ id }) => id) } } }),
      ).toBe(0);
    }));
});
