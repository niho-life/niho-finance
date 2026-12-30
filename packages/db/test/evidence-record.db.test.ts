import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildReadingProposal,
  createUser,
  createWallet,
  EXPENSE_CATEGORY_ACCOUNT_CODES,
  expenseEvidenceDetails,
  getDocumentDetail,
  listRecordableEvidenceIds,
  loadLastEvidencePayment,
  newId,
  postSimpleEntry,
  recordDocumentReading,
  registerDocument,
  saveExpenseWait,
  submitExpenseClaim,
  voidJournalEntry,
  type SimpleEntryFormInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { loadExpenseCategoryAccounts } from "../src/expense-category";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const spentOn = "2390-06-20" as const;

describe.skipIf(!hasTestDatabase)("recording from evidence (撮影から記録まで)", () => {
  let prisma: PrismaClient;
  let refs: SeededRefs;
  let bank: { id: string };
  let cash: { id: string };

  const newActor = () => `evidence-record-${newId().toLowerCase()}@example.com`;

  beforeAll(async () => {
    prisma = testPrisma();
    refs = await seededRefs(prisma);
    await createFiscalYear(prisma, { no: 490, startDate: "2390-04-01", endDate: "2391-03-31" });
    const by = { actor: newActor() };
    bank = await createWallet(prisma, { name: `記録テスト口座${newId()}`, kind: "bank" }, by);
    cash = await createWallet(prisma, { name: `記録テスト現金${newId()}`, kind: "cash" }, by);
  });

  async function document(actor: string) {
    const result = await registerDocument(
      prisma,
      {
        storageKey: `documents/2026/10/${newId()}.jpg`,
        sha256: randomBytes(32).toString("hex"),
        mime: "image/jpeg",
        byteSize: 100,
        originalName: "架空の領収書.jpg",
        source: "upload",
      },
      { actor },
    );
    return result.document.id;
  }

  function form(
    walletId: string,
    documentId: string,
  ): Extract<SimpleEntryFormInput, { type: "expense" }> {
    return {
      type: "expense",
      entryDate: spentOn,
      description: "架空の経費",
      timing: "settled",
      dueDate: "",
      documentId,
      counterpart: `wallet:${walletId}`,
      detailLines: [],
      accountId: refs.account("5330"),
      amount: "1100",
      taxCategoryCode: "purchase_10",
      segmentId: refs.segment("corporate"),
      partnerId: "",
      memoTagIds: [],
    };
  }

  async function wait(actor: string, documentId: string) {
    await saveExpenseWait(
      prisma,
      { requestId: randomUUID(), walletId: bank.id, form: form(bank.id, documentId), documentId },
      { actor },
    );
  }

  it("takes the latest of the person's own records with evidence", async () => {
    const actor = newActor();
    expect(await loadLastEvidencePayment(prisma, actor)).toBeNull();

    // Without evidence: not counted.
    await postSimpleEntry(prisma, form(cash.id, ""), { actor });
    expect(await loadLastEvidencePayment(prisma, actor)).toBeNull();

    await postSimpleEntry(prisma, form(cash.id, await document(actor)), { actor });
    expect(await loadLastEvidencePayment(prisma, actor)).toEqual({ kind: "cash" });
    expect(await loadLastEvidencePayment(prisma, newActor())).toBeNull();

    await wait(actor, await document(actor));
    expect(await loadLastEvidencePayment(prisma, actor)).toEqual({
      kind: "company",
      walletId: bank.id,
    });

    // A cancelled (voided) entry goes back to the one before.
    const entry = await postSimpleEntry(prisma, form(cash.id, await document(actor)), { actor });
    expect(await loadLastEvidencePayment(prisma, actor)).toEqual({ kind: "cash" });
    await voidJournalEntry(prisma, entry.id, { actor, reason: "架空の取消" });
    expect(await loadLastEvidencePayment(prisma, actor)).toEqual({
      kind: "company",
      walletId: bank.id,
    });
  });

  it("is null after 未払, an employee's claim and a wallet no longer in use", async () => {
    const actor = newActor();
    const partner = await prisma.partner.create({
      data: { id: newId(), name: `架空仕入先${newId().slice(-6)}`, kind: "vendor" },
    });
    await postSimpleEntry(prisma, form(cash.id, await document(actor)), { actor });
    await postSimpleEntry(
      prisma,
      {
        ...form(cash.id, await document(actor)),
        timing: "later",
        dueDate: "2390-07-31",
        counterpart: "",
        partnerId: partner.id,
      },
      { actor },
    );
    expect(await loadLastEvidencePayment(prisma, actor)).toBeNull();

    const claimant = await createUser(
      prisma,
      { email: newActor(), name: "架空の立替担当", role: "accountant" },
      { actor },
    );
    await postSimpleEntry(prisma, form(cash.id, await document(actor)), { actor });
    await submitExpenseClaim(
      prisma,
      {
        claimantId: claimant.id,
        spentOn,
        amount: "1100",
        description: "架空の立替",
        accountId: refs.account("5330"),
        taxCategoryCode: "purchase_10",
        segmentId: refs.segment("corporate"),
        partnerId: "",
        documentId: await document(actor),
      },
      { actor },
    );
    expect(await loadLastEvidencePayment(prisma, actor)).toBeNull();

    const closed = await createWallet(
      prisma,
      { name: `記録テスト停止${newId()}`, kind: "bank" },
      { actor },
    );
    await postSimpleEntry(prisma, form(closed.id, await document(actor)), { actor });
    await prisma.wallet.update({ where: { id: closed.id }, data: { isActive: false } });
    expect(await loadLastEvidencePayment(prisma, actor)).toBeNull();
  });

  it("lists only the documents still to be recorded, in the given order", async () => {
    const actor = newActor();
    const [open, recorded, waiting, other] = [
      await document(actor),
      await document(actor),
      await document(actor),
      await document(actor),
    ];
    await postSimpleEntry(prisma, form(cash.id, recorded), { actor });
    await wait(actor, waiting);
    expect(
      await listRecordableEvidenceIds(prisma, [other, "missing", recorded, waiting, open]),
    ).toEqual([other, open]);
  });

  it("suggests the active account of the reading's category", async () => {
    const actor = newActor();
    const id = await document(actor);
    await recordDocumentReading(
      prisma,
      {
        documentId: id,
        extraction: {
          version: 1,
          status: "proposed",
          readAt: new Date().toISOString(),
          provider: "recorded",
          model: "claude-haiku-5-5",
          reading: {
            documentType: "receipt",
            legible: true,
            issuerName: "架空書店",
            registrationNumber: null,
            registrationNumberAsPrinted: null,
            transactionDate: spentOn,
            transactionDateAsPrinted: spentOn,
            currency: "JPY",
            totalAmount: "1100",
            rates: [],
            description: null,
            expenseCategory: "books",
          },
          issues: [],
          registry: null,
          registryError: null,
          error: null,
        },
        usage: [],
        today: spentOn,
      },
      { actor },
    );
    const suggestion = async () => {
      const detail = await getDocumentDetail(prisma, id);
      return expenseEvidenceDetails(detail!, await buildReadingProposal(prisma, id))
        .suggestedAccountId;
    };
    const code = EXPENSE_CATEGORY_ACCOUNT_CODES.books;
    expect(await suggestion()).toBe(refs.account(code));

    const account = { id: refs.account(code) };
    await prisma.account.update({ where: account, data: { isActive: false } });
    try {
      expect(await suggestion()).toBeUndefined();
      await prisma.account.update({ where: account, data: { isActive: true, code: "X5420" } });
      expect(await suggestion()).toBeUndefined();
    } finally {
      await prisma.account.update({ where: account, data: { isActive: true, code } });
    }
  });

  it("後から足した分類は、番号を独自の科目に使う会社では提案しない", async () => {
    const account = { id: refs.account(EXPENSE_CATEGORY_ACCOUNT_CODES.outsourcing) };
    const before = await prisma.account.findUniqueOrThrow({
      where: account,
      select: { name: true, standardChart: true },
    });
    try {
      await prisma.account.update({ where: account, data: { standardChart: false } });
      expect((await loadExpenseCategoryAccounts(prisma)).get("outsourcing")).toBe(account.id);
      await prisma.account.update({ where: account, data: { name: "材料費" } });
      expect((await loadExpenseCategoryAccounts(prisma)).has("outsourcing")).toBe(false);
    } finally {
      await prisma.account.update({ where: account, data: before });
    }
  });
});
