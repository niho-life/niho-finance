import { randomUUID } from "node:crypto";
import type { CalendarDate } from "@niho-finance/ledger";
import type { FiscalYear, PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createWallet,
  listExpenseWaits,
  newId,
  registerExpenseWaitFromStatement,
  registerWalletTransaction,
  saveExpenseWait,
  undoExpenseWaitMatch,
  toDbDate,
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

  function form(description: string, amount: bigint) {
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
});
