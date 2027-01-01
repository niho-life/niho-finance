// Requires features: expenses
import { randomBytes, randomUUID } from "node:crypto";
import type { CalendarDate } from "@niho-finance/ledger";
import type { FiscalYear, PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createUser,
  createWallet,
  listExpenseWaits,
  loadActionCenter,
  newId,
  recordExpenseWait,
  registerDocument,
  registerExpenseWaitFromStatement,
  registerWalletTransaction,
  saveExpenseWait,
  submitExpenseClaimForWait,
  undoExpenseWaitMatch,
  toDbDate,
  type SimpleEntryFormInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const actor = "expense-waits-tester@example.com";
const spentOn = "2301-06-20" as const;

describe.skipIf(!hasTestDatabase)("expense waits (会社口座の明細待ち)", () => {
  let prisma: PrismaClient;
  let refs: SeededRefs;
  let year: FiscalYear;
  let bank: { id: string };
  let lineCount = 0;

  beforeAll(async () => {
    prisma = testPrisma();
    refs = await seededRefs(prisma);
    year = await createFiscalYear(prisma, {
      no: 901,
      startDate: "2301-04-01",
      endDate: "2302-03-31",
      tax: { consumptionTax: "exempt", accountingMethod: "tax_inclusive" },
    });
    bank = await createWallet(
      prisma,
      { name: `経費待ちテスト${newId()}`, kind: "bank" },
      { actor },
    );
  });

  function form(
    description: string,
    amount: bigint,
  ): Extract<SimpleEntryFormInput, { type: "expense" }> {
    return {
      type: "expense",
      entryDate: spentOn,
      description,
      timing: "settled",
      dueDate: "",
      documentId: "",
      counterpart: `wallet:${bank.id}`,
      detailLines: [],
      accountId: refs.account("5330"),
      amount: amount.toString(),
      taxCategoryCode: "purchase_10",
      segmentId: refs.segment("corporate"),
      partnerId: "",
      memoTagIds: [],
    };
  }

  async function addStatement(date: CalendarDate, amount: bigint, counterpartyRaw: string) {
    lineCount += 1;
    const row = await prisma.walletTransaction.create({
      data: {
        id: newId(),
        walletId: bank.id,
        txnDate: toDbDate(date),
        amount,
        descriptionRaw: "架空のカード利用",
        counterpartyRaw,
        externalId: `expense-wait-${lineCount}-${newId()}`,
      },
    });
    return row.id;
  }

  it("preserves the acquisition date when a fixed asset statement arrives later", async () => {
    const saved = await saveExpenseWait(
      prisma,
      {
        requestId: randomUUID(),
        walletId: bank.id,
        form: {
          ...form("架空の備品", 240_000n),
          assetDecision: {
            kind: "life",
            life: "4",
            accountId: refs.account("1510"),
            name: "架空の備品",
            inServiceDate: spentOn,
          },
        },
      },
      { actor },
    );
    const statementId = await addStatement("2301-06-22", -240_000n, "架空 商店");
    const matched = await registerExpenseWaitFromStatement(prisma, saved.id, statementId, {
      actor,
    });
    const asset = await prisma.fixedAsset.findFirstOrThrow({
      where: { acquisitionEntryId: matched.entry.id },
    });
    expect(asset.acquisitionDate).toEqual(toDbDate(spentOn));
    expect(asset.inServiceDate).toEqual(toDbDate(spentOn));
    expect(
      (await prisma.journalEntry.findUniqueOrThrow({ where: { id: matched.entry.id } })).entryDate,
    ).toEqual(toDbDate(spentOn));
  });

  it("saves without a journal, offers exact candidates, posts once, and undoes with a reversal", async () => {
    expect(year.status).toBe("open");
    const before = await prisma.journalEntry.count();
    const requestId = randomUUID();
    const payload = {
      requestId,
      walletId: bank.id,
      form: form("クラウド利用料", 1_500n),
      partnerName: "架空 商店",
    };
    const saved = await saveExpenseWait(prisma, payload, { actor });
    const retried = await saveExpenseWait(prisma, payload, { actor });
    expect(retried.id).toBe(saved.id);
    expect(await prisma.journalEntry.count()).toBe(before);
    expect(await prisma.expenseWait.count({ where: { requestId, status: "waiting" } })).toBe(1);

    await addStatement("2301-06-22", -1_500n, "架空  商店");
    await addStatement("2301-06-20", -1_500n, "別の店");
    const waiting = await listExpenseWaits(prisma);
    const row = waiting.find((item) => item.id === saved.id);
    expect(row?.candidates).toHaveLength(1);
    expect(row?.candidates[0]).toMatchObject({ amount: "1500", samePartner: true });

    const statementId = row?.candidates[0]?.id;
    expect(statementId).toBeTruthy();
    const center = await loadActionCenter(prisma, spentOn);
    expect(center.waiting.find((item) => item.waitId === saved.id)).toMatchObject({
      label: "今すぐ記録",
      href: `/record?type=expense&wait=${saved.id}`,
    });
    expect(center.items.some((item) => item.key === `wait:${saved.id}`)).toBe(false);
    expect(center.items.find((item) => item.statementId === statementId)).toMatchObject({
      category: "record",
      waitId: saved.id,
      label: "照合を確認",
    });
    await expect(
      registerWalletTransaction(
        prisma,
        statementId!,
        {
          description: "架空のカード利用",
          partnerId: "",
          lines: [
            {
              accountId: refs.account("5330"),
              amount: null,
              taxCategoryCode: "purchase_10",
              segmentId: refs.segment("corporate"),
              partnerId: "",
              description: null,
            },
          ],
        },
        { actor },
      ),
    ).rejects.toMatchObject({ code: "EXPENSE_WAIT" });
    const matched = await registerExpenseWaitFromStatement(prisma, saved.id, statementId!, {
      actor,
    });
    const retryMatch = await registerExpenseWaitFromStatement(prisma, saved.id, statementId!, {
      actor,
    });
    expect(retryMatch).toMatchObject({ alreadyMatched: true, entry: { id: matched.entry.id } });
    expect(await prisma.journalEntry.count()).toBe(before + 1);
    expect(
      await prisma.walletTransaction.findUniqueOrThrow({ where: { id: statementId! } }),
    ).toMatchObject({
      status: "registered",
      journalEntryId: matched.entry.id,
    });
    const lines = await prisma.journalLine.findMany({
      where: { journalEntryId: matched.entry.id },
    });
    expect(lines.reduce((sum, line) => sum + (line.side === "debit" ? line.amount : 0n), 0n)).toBe(
      lines.reduce((sum, line) => sum + (line.side === "credit" ? line.amount : 0n), 0n),
    );

    const undone = await undoExpenseWaitMatch(prisma, saved.id, { actor });
    expect(undone.reversalNo).toBeGreaterThan(0);
    expect(await prisma.journalEntry.count()).toBe(before + 2);
    expect(await prisma.expenseWait.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({
      status: "waiting",
      walletTransactionId: null,
      journalEntryId: null,
    });
    expect(
      await prisma.walletTransaction.findUniqueOrThrow({ where: { id: statementId! } }),
    ).toMatchObject({
      status: "pending",
      journalEntryId: null,
    });
  });

  async function evidence() {
    const result = await registerDocument(
      prisma,
      {
        storageKey: `documents/2301/06/${newId()}.pdf`,
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 1024,
        originalName: "架空領収書.pdf",
        source: "upload",
        kind: "receipt",
      },
      { actor },
    );
    return result.document;
  }

  async function waitWithEvidence(
    description: string,
    overrides: Partial<ReturnType<typeof form>> = {},
  ) {
    const document = await evidence();
    const values = { ...form(description, 13_500n), ...overrides, documentId: document.id };
    const payload = { requestId: randomUUID(), walletId: bank.id, form: values };
    const saved = await saveExpenseWait(prisma, payload, { actor });
    const row = await prisma.expenseWait.findUniqueOrThrow({ where: { id: saved.id } });
    return {
      document,
      values,
      payload,
      id: saved.id,
      reference: { id: saved.id, updatedAt: row.updatedAt.toISOString() },
    };
  }

  it.each(["cash", "owner", "unpaid"] as const)(
    "records %s and closes the wait with the same evidence",
    async (method) => {
      const { id, document, values, reference } = await waitWithEvidence(`支払方法変更 ${method}`);
      const partner = await prisma.partner.findFirstOrThrow({ where: { isActive: true } });
      const wallet =
        method === "unpaid"
          ? null
          : await prisma.wallet.findFirstOrThrow({
              where: { kind: method, isActive: true },
            });
      const input: SimpleEntryFormInput = wallet
        ? { ...values, counterpart: `wallet:${wallet.id}` }
        : {
            ...values,
            counterpart: "",
            timing: "later",
            dueDate: "2301-07-01",
            partnerId: partner.id,
          };
      const posted = await recordExpenseWait(prisma, reference, method, input, { actor });
      expect(posted.openTradeId !== undefined).toBe(method === "unpaid");
      expect(
        await prisma.documentLink.findFirst({ where: { documentId: document.id } }),
      ).toMatchObject({
        journalEntryId: posted.id,
      });
      const row = await prisma.expenseWait.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({
        status: "cancelled",
        documentId: document.id,
        spentOn: toDbDate(spentOn),
      });
      expect(row.cancelReason).toContain("支払方法を");
      const audit = await prisma.auditLog.findMany({
        where: { entityId: id, action: "expense_wait.cancel" },
        select: { actor: true, reason: true, before: true, after: true },
      });
      expect(audit).toMatchObject([
        {
          actor,
          reason: row.cancelReason,
          before: { status: "waiting" },
          after: { status: "cancelled", recordedEntry: { id: posted.id, no: posted.no } },
        },
      ]);
      expect(
        (await loadActionCenter(prisma, spentOn)).waiting.some((item) => item.waitId === id),
      ).toBe(false);
    },
  );

  it("keeps the wait and its evidence when posting in a locked month fails", async () => {
    await createFiscalYear(prisma, {
      no: 902,
      startDate: "2302-04-01",
      endDate: "2303-03-31",
      lockedThrough: "2302-06-30",
    });
    const { id, document, values, reference } = await waitWithEvidence("締め済みの待機経費", {
      entryDate: "2302-06-20",
    });
    const cash = await prisma.wallet.findFirstOrThrow({ where: { kind: "cash" } });
    const before = await prisma.expenseWait.findUniqueOrThrow({ where: { id } });
    const journalCount = await prisma.journalEntry.count();
    const input = { ...values, counterpart: `wallet:${cash.id}` };
    await expect(
      recordExpenseWait(prisma, reference, "cash", input, { actor }),
    ).rejects.toMatchObject({
      errors: [expect.objectContaining({ code: "PERIOD_LOCKED" })],
    });
    await expect(
      recordExpenseWait(
        prisma,
        reference,
        "cash",
        { ...input, entryDate: "2302-07-01" },
        { actor },
      ),
    ).rejects.toMatchObject({ field: "entryDate" });
    expect(await prisma.expenseWait.findUniqueOrThrow({ where: { id } })).toEqual(before);
    expect(await prisma.documentLink.count({ where: { documentId: document.id } })).toBe(0);
    expect(await prisma.document.findUniqueOrThrow({ where: { id: document.id } })).toMatchObject({
      status: "inbox",
    });
    expect(await prisma.journalEntry.count()).toBe(journalCount);
    expect(
      await prisma.auditLog.count({ where: { entityId: id, action: "expense_wait.cancel" } }),
    ).toBe(0);
  });

  it("serializes competing changes for the same wait and rejects a subsequent draft edit", async () => {
    const { id, document, values, payload, reference } =
      await waitWithEvidence("同時に記録する待機経費");
    const cash = await prisma.wallet.findFirstOrThrow({ where: { kind: "cash" } });
    const owner = await prisma.wallet.findFirstOrThrow({ where: { kind: "owner" } });
    const journalCount = await prisma.journalEntry.count();
    const results = await Promise.allSettled([
      recordExpenseWait(
        prisma,
        reference,
        "cash",
        { ...values, counterpart: `wallet:${cash.id}` },
        { actor },
      ),
      recordExpenseWait(
        prisma,
        reference,
        "owner",
        { ...values, counterpart: `wallet:${owner.id}` },
        { actor },
      ),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejection: unknown = results.find((result) => result.status === "rejected")?.reason;
    expect(rejection).toMatchObject({
      message: "この経費はすでに処理済みです。要対応を開き直してください",
    });
    await expect(
      saveExpenseWait(
        prisma,
        { ...payload, form: { ...values, description: "再保存" } },
        { actor },
      ),
    ).rejects.toThrow("この経費はすでに処理済みです");
    expect(await prisma.journalEntry.count()).toBe(journalCount + 1);
    expect(await prisma.documentLink.count({ where: { documentId: document.id } })).toBe(1);
    expect(
      await prisma.auditLog.count({ where: { entityId: id, action: "expense_wait.cancel" } }),
    ).toBe(1);
  });

  it("rejects a stale payment form after a company-payment edit", async () => {
    const { id, document, values, payload, reference } =
      await waitWithEvidence("会社側で編集する経費");
    const cash = await prisma.wallet.findFirstOrThrow({ where: { kind: "cash" } });
    const journalCount = await prisma.journalEntry.count();
    const updated = { ...values, description: "会社側の新しい入力" };
    await saveExpenseWait(prisma, { ...payload, form: updated }, { actor });
    await expect(
      recordExpenseWait(
        prisma,
        reference,
        "cash",
        { ...values, counterpart: `wallet:${cash.id}` },
        { actor },
      ),
    ).rejects.toThrow("待機中の経費が更新されました");
    expect(await prisma.expenseWait.findUniqueOrThrow({ where: { id } })).toMatchObject({
      description: updated.description,
      status: "waiting",
    });
    expect(await prisma.documentLink.count({ where: { documentId: document.id } })).toBe(0);
    expect(await prisma.journalEntry.count()).toBe(journalCount);
  });

  it("records an employee claim with the original split, tax, segments and memo tags", async () => {
    const claimant = await createUser(
      prisma,
      {
        email: `expense-wait-${newId().toLowerCase()}@example.com`,
        name: "架空の立替担当",
        role: "accountant",
      },
      { actor },
    );
    const tag = await prisma.memoTag.findFirstOrThrow({ where: { isActive: true } });
    const extra = {
      accountId: refs.account("5320"),
      amount: "2300",
      taxCategoryCode: "na",
      segmentId: refs.segment("platform"),
      memoTagIds: [tag.id],
    };
    const { id, document, values, reference } = await waitWithEvidence("内訳つきの社員立替", {
      memoTagIds: [tag.id],
      detailLines: [extra],
    });
    const input = {
      claimantId: claimant.id,
      spentOn,
      amount: "15800",
      accountId: values.accountId,
      taxCategoryCode: values.taxCategoryCode,
      segmentId: values.segmentId,
      partnerId: values.partnerId,
      description: values.description,
      documentId: document.id,
    };
    await expect(
      submitExpenseClaimForWait(prisma, reference, { ...input, documentId: "" }, { actor }),
    ).rejects.toMatchObject({ field: "documentId" });
    const posted = await submitExpenseClaimForWait(prisma, reference, input, { actor });
    expect(
      await prisma.expenseClaim.findFirst({ where: { journalEntryId: posted.id } }),
    ).toMatchObject({
      amount: 15_800n,
      claimantId: claimant.id,
      documentId: document.id,
      status: "submitted",
    });
    expect(
      await prisma.journalLine.findMany({
        where: { journalEntryId: posted.id },
        orderBy: { lineNo: "asc" },
        include: { subAccount: { select: { name: true } }, memoTags: true },
      }),
    ).toMatchObject([
      {
        side: "debit",
        amount: 13_500n,
        accountId: values.accountId,
        memoTags: [{ memoTagId: tag.id }],
      },
      {
        side: "debit",
        amount: 2_300n,
        accountId: extra.accountId,
        taxCategoryCode: extra.taxCategoryCode,
        segmentId: extra.segmentId,
        memoTags: [{ memoTagId: tag.id }],
      },
      { side: "credit", amount: 15_800n, subAccount: { name: "立替精算" } },
    ]);
    expect(
      await prisma.documentLink.findFirst({ where: { documentId: document.id } }),
    ).toMatchObject({
      journalEntryId: posted.id,
    });
    expect(await prisma.expenseWait.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "cancelled",
      cancelReason: "支払方法を社員立替に変更して記録",
    });
  });
});
