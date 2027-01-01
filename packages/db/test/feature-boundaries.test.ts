// Requires features: books expenses invoicing
import { expect, it, vi } from "vitest";
import type { Db } from "../src/audit";
import type { Tx } from "../src/transaction";
import { collectActions } from "../src/action-center";
import { cancelStatementDeposit } from "../src/book-statements";
import { books } from "../src/features/books";
import { expenses } from "../src/features/expenses";
import { journalExport } from "../src/features/journal-export";
import { loadTransferOptions } from "../src/transfer-batches";

const selected = vi.hoisted(() => ({ books: false }));
vi.mock("../src/features", () => ({
  get features() {
    return selected.books ? [books, expenses] : [expenses];
  },
}));

vi.mock("../src/payables", async (original) => ({
  ...(await original<object>()),
  listPayables: () => ({ rows: [] }),
  listOpenPayables: () => [],
}));
vi.mock("../src/manual-trades", async (original) => ({
  ...(await original<object>()),
  listManualOpenTrades: () => [],
}));
vi.mock("../src/expenses", async (original) => ({
  ...(await original<object>()),
  loadExpenseOverview: () => ({
    unpaid: {
      groups: [
        {
          claimant: { id: "person", displayName: "例" },
          claims: [{ id: "one", spentOn: "2027-01-01", amount: 800n }],
        },
      ],
    },
  }),
}));

it.each([false, true])("帳簿の宣言 %s で立替の振込元と入金取消を扱う", async (enabled) => {
  selected.books = enabled;
  const findUnique = vi.fn(() => ({ statementId: "deposit", cancelledAt: null }));
  const update = vi.fn();
  const audit = vi.fn();
  const db = {
    wallet: { findMany: () => [] },
    transferBatch: { findMany: () => [] },
    user: { findUnique: () => null },
    depositAllocation: { findUnique, update: vi.fn(), findFirst: () => null },
    walletTransaction: {
      count: () => 0,
      findUniqueOrThrow: () => ({ status: "registered", journalEntryId: "entry", amount: 800n }),
      update,
    },
    auditLog: { create: audit },
  } as unknown as Tx;
  const result = await loadTransferOptions(db, "general");
  expect(result.rows).toMatchObject([{ ref: "claim:one", amount: 800n, label: "例" }]);
  expect(await cancelStatementDeposit(db, "entry", { actor: "owner" })).toBe(enabled);
  expect(update).toHaveBeenCalledTimes(enabled ? 1 : 0);
  expect(audit).toHaveBeenCalledTimes(enabled ? 1 : 0);
  if (enabled)
    expect(update).toHaveBeenCalledWith({
      where: { id: "deposit" },
      data: { status: "pending", journalEntryId: null, settledAt: null },
    });
  expect(findUnique).toHaveBeenCalledTimes(enabled ? 1 : 0);
});

it("帳簿の無い構成で支払待ちと未渡しの仕訳を表示する", async () => {
  selected.books = false;
  const db = {
    document: { findMany: () => [] },
    expenseClaim: {
      findMany: () => [
        {
          id: "one",
          spentOn: new Date("2027-01-01"),
          description: "交通費",
          amount: 800n,
          claimant: { id: "person", name: "例" },
          partner: null,
        },
      ],
    },
    journalEntry: { findFirst: () => ({ id: "entry" }), count: () => 1 },
  } as unknown as Db;
  const result = await collectActions([expenses, journalExport], db, "2027-02-01", {
    books: false,
  });
  expect(result.items.map((item) => item.status)).toContain("立替未精算");
  expect(result.items.some((item) => item.href === "/export")).toBe(true);
  expect(result.waiting).toEqual([]);
});
