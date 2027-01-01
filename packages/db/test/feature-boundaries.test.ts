// Requires features: books expenses invoicing payroll
import { expect, it, vi } from "vitest";
import type { Db } from "../src/audit";
import type { Tx } from "../src/transaction";
import { featureRecord } from "../src/company-features";
import { loadLaborRenewal } from "../src/labor-renewal";
import { RENEWAL_PREFIX, showLaborRenewals } from "../src/labor-insurance";
import { previewPriorPay } from "../src/prior-pay";
import { getPreapprovalSettings } from "../src/preapproval-settings";
import { runRecurringInvoiceAutomation } from "../src/recurring-invoices";
import { collectActions } from "../src/action-center";
import { cancelStatementDeposit } from "../src/book-statements";
import { books } from "../src/features/books";
import { payroll } from "../src/features/payroll";
import { expenses } from "../src/features/expenses";
import { journalExport } from "../src/features/journal-export";
import { loadTransferOptions } from "../src/transfer-batches";

const selected = vi.hoisted(() => ({ books: false, payroll: false, expenses: true }));
vi.mock("../src/features", () => ({
  get features() {
    if (!selected.expenses) return [];
    return selected.books ? [books, expenses] : selected.payroll ? [expenses, payroll] : [expenses];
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
  const count = vi.fn().mockResolvedValue(1);
  const update = vi.fn();
  const audit = vi.fn();
  const db = {
    company: { findFirst: () => null },
    wallet: { findMany: () => [] },
    transferBatch: { findMany: () => [] },
    user: { findUnique: () => null },
    depositAllocation: {
      findUnique,
      count,
      update: vi.fn(),
      findFirst: () => null,
    },
    walletTransaction: {
      count: () => 0,
      findUniqueOrThrow: () => ({ status: "registered", journalEntryId: "entry", amount: 800n }),
      update,
    },
    auditLog: { create: audit },
  } as unknown as Tx;
  const result = await loadTransferOptions(db, "general");
  expect(result.rows).toMatchObject([{ ref: "claim:one", amount: 800n, label: "例" }]);
  if (enabled) {
    expect(await cancelStatementDeposit(db, "entry", { actor: "owner" })).toBe(true);
  } else {
    const cancel = () => cancelStatementDeposit(db, "entry", { actor: "owner" });
    await expect(cancel()).rejects.toThrow(
      "明細と照合した入金です。帳簿を入にして取り消してください",
    );
    expect(count).toHaveBeenCalledWith({
      where: { journalEntryId: "entry", cancelledAt: null },
    });
    count.mockResolvedValueOnce(0);
    expect(await cancel()).toBe(false);
  }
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
    serviceContract: { findMany: () => [] },
    company: { findFirst: () => null },
    calendarItem: { findMany: () => [] },
  } as unknown as Db;
  const result = await collectActions([expenses, journalExport], db, "2027-02-01", {
    books: false,
  });
  expect(result.items.map((item) => item.status)).toContain("立替未精算");
  expect(result.items.some((item) => item.href === "/export")).toBe(true);
  expect(result.waiting).toEqual([]);
});

it.each([false, true])("給与の宣言 %s でも契約の期限を一度だけ載せる", async (enabled) => {
  selected.books = false;
  selected.payroll = enabled;
  const id = "service_contract.notice.example";
  const db = {
    document: { findMany: () => [] },
    expenseClaim: { findMany: () => [] },
    serviceContract: { findMany: () => [] },
    company: { findFirst: () => null },
    calendarItem: {
      findMany: () => [
        {
          id,
          ruleKey: id,
          fiscalYearId: null,
          title: "契約の更新予告",
          dueDate: new Date("2027-02-02"),
        },
      ],
    },
  } as unknown as Db;
  const { items } = await collectActions(
    enabled ? [expenses, payroll] : [expenses],
    db,
    "2027-02-01",
    { books: false },
  );
  expect(items).toMatchObject([
    { key: "deadline:" + id, href: "/payables/contracts/example/notice" },
  ]);
});

it("列が入でも宣言が無い給与・定期請求・事前申請を使わない", async () => {
  selected.books = false;
  selected.payroll = false;
  const company = { ...featureRecord("column", () => true), laborInsuranceNumber: "架空" };
  const db = { company: { findFirst: () => company } } as unknown as Db;
  await expect(previewPriorPay(db, { csv: Buffer.from("") })).rejects.toThrow("給与の設定");
  await expect(loadLaborRenewal(db, 2026)).rejects.toThrow("給与の機能");
  expect(await showLaborRenewals(db, [{ ruleKey: `${RENEWAL_PREFIX}2026` }])).toBe(false);
  expect(await runRecurringInvoiceAutomation(db, "2026-12-25", vi.fn())).toEqual({ failed: 0 });
  selected.expenses = false;
  expect((await getPreapprovalSettings(db)).enabled).toBe(false);
  selected.expenses = true;
});
