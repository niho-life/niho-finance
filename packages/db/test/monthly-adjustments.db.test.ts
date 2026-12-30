import { buildConsumptionTaxSummary } from "@niho-finance/reports";
import { describe, expect, it } from "vitest";
import {
  addStandardAccounts,
  attachExpenseSchedule,
  cancelExpenseSchedule,
  postMonthlyExpenses,
  postYearEndExpenses,
  voidYearEndExpenses,
  loadFinancialStatementsSource,
  loadExpenseSchedules,
  postSimpleEntry,
  registerWalletTransaction,
  type SimpleEntryFormInput,
  closeFiscalYearThrough,
  closeYear,
  correctJournalEntry,
  disposeFixedAsset,
  getFixedAssetDetail,
  getJournalEntryDetail,
  loadFixedAssetLedger,
  loadFixedAssetRegister,
  loadMonthlyAdjustments,
  postDepreciation,
  postInventory,
  postJournalEntryInTransaction,
  postMonthlyDepreciation,
  postMonthlyInventory,
  postVoucherEntry,
  registerFixedAsset,
  setCompanyFeature,
  startYearEnd,
  updateFixedAsset,
  voidJournalEntryInTransaction,
  voidJournalEntryWithOpenDate,
  voidMonthlyAdjustment,
} from "../src";
import { loadInventory, loadDepreciationRows } from "../src/year-end";
import { newId } from "../src/ids";
import { toDbDate } from "../src/dates";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const actor = "monthly-adjustments@example.com";
const options = { actor };
const first = "2022-04";
const second = "2022-05";

async function fixture(run: (tx: Tx, yearId: string) => Promise<void>) {
  const rollback = new Error("rollback");
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await tx.user.create({ data: { id: newId(), email: actor, role: "accountant" } });
        const year = await createFiscalYear(tx, {
          no: 8200,
          startDate: "2022-04-01",
          endDate: "2023-03-31",
        });
        await createFiscalYear(tx, { no: 8201, startDate: "2023-04-01", endDate: "2024-03-31" });
        await run(tx, year.id);
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}

async function asset(tx: Tx, name: string) {
  const refs = await seededRefs(tx);
  const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "bank" } });
  return registerFixedAsset(
    tx,
    {
      source: "purchase",
      counterpart: `wallet:${wallet.id}`,
      entryDate: "2022-04-12",
      amount: "600001",
      taxCategoryCode: "purchase_10",
      accountId: refs.account("1510"),
      name,
      method: "declining_balance",
      usefulLifeYears: "4",
      segmentId: "",
      note: "",
    },
    options,
  );
}

describe.skipIf(!hasTestDatabase)("月次の決算整理", () => {
  it.each([true, false])("期末・翌期の償却額と簿価（月次 %s）", async (enabled) => {
    await fixture(async (tx, yearId) => {
      const tool = await asset(tx, "備品");
      expect(await loadMonthlyAdjustments(tx, first)).toBeNull();
      if (enabled) {
        await setCompanyFeature(tx, "monthlyAdjustments", true, options);
        const before = await loadFixedAssetLedger(tx, yearId);
        const proposal = await loadMonthlyAdjustments(tx, first);
        expect(proposal?.depreciation).toMatchObject({ total: 25000n, posted: false });
        const [posted] = await postMonthlyDepreciation(tx, first, options);
        expect(await getJournalEntryDetail(tx, posted!.entry.id)).toMatchObject({
          description: "減価償却費 備品 4月分",
          kind: "normal",
          sourceKind: "fixed_asset",
          sourceId: tool.id,
          entryDate: "2022-04-30",
        });
        expect((await loadFixedAssetLedger(tx, yearId)).rows).toEqual(before.rows);
        expect(
          (await loadFixedAssetRegister(tx, yearId)).find(
            (row) =>
              row.accountId === before.rows.find((row) => row.assetId === tool.id)?.accountId,
          )?.depreciation,
        ).toBe(25000n);
        expect(
          await tx.auditLog.count({
            where: { action: "journal_entry.post", entityId: posted!.entry.id },
          }),
        ).toBe(1);
        await expect(
          updateFixedAsset(tx, tool.id, { usefulLifeYears: "5" }, options),
        ).rejects.toThrow();
        await expect(postMonthlyDepreciation(tx, first, options)).rejects.toThrow("登録済み");
        await expect(
          postMonthlyDepreciation(tx, second, options, [{ assetId: tool.id, amount: 1n }]),
        ).rejects.toThrow("償却額が変わりました");
        await postMonthlyDepreciation(tx, "2022-07", options);
        await expect(
          voidMonthlyAdjustment(tx, first, "depreciation", "取消", options),
        ).rejects.toThrow("後の月");
        await expect(
          voidMonthlyAdjustment(tx, "2022-07", "depreciation", "", options),
        ).rejects.toThrow();
        await voidMonthlyAdjustment(tx, "2022-07", "depreciation", "取消", options);
        await postMonthlyDepreciation(tx, "2022-07", options);
        await setCompanyFeature(tx, "monthlyAdjustments", false, options);
        expect((await loadMonthlyAdjustments(tx, "2022-07"))?.depreciation.total).toBe(75000n);
        expect(await loadMonthlyAdjustments(tx, "2022-08")).toBeNull();
      } else {
        await expect(postMonthlyDepreciation(tx, first, options)).rejects.toThrow("オン");
      }
      await startYearEnd(tx, yearId, {}, options);
      const posted = await postDepreciation(tx, yearId, {}, options);
      expect(posted.map((row) => row.amount)).toEqual([enabled ? 200000n : 300000n]);
      await closeYear(tx, yearId, {}, options);
      expect((await getFixedAssetDetail(tx, tool.id))?.schedule.slice(0, 2)).toMatchObject([
        { amount: 300000n, closing: 300001n, state: "posted" },
        { amount: 150000n, opening: 300001n },
      ]);
    });
  });

  it("計上済みが当期の額を超えたら期末の登録を拒否する", async () => {
    await fixture(async (tx, yearId) => {
      const tool = await asset(tx, "備品");
      const refs = await seededRefs(tx);
      const line = { amount: 300001n, taxCategoryCode: "na", taxAmount: 0n };
      await postJournalEntryInTransaction(
        tx,
        {
          fiscalYearId: yearId,
          entryDate: "2022-04-30",
          kind: "normal",
          sourceKind: "fixed_asset",
          sourceId: tool.id,
          description: "減価償却費 備品 4月分",
          lines: [
            {
              ...line,
              side: "debit",
              accountId: refs.account("5460"),
              segmentId: refs.segment("corporate"),
            },
            { ...line, side: "credit", accountId: refs.account("1590") },
          ],
        },
        options,
      );
      await startYearEnd(tx, yearId, {}, options);
      await expect(postDepreciation(tx, yearId, {}, options)).rejects.toThrow(
        "月次で登録した額が当期の額を超えています。月次の償却を取り消してください",
      );
    });
  });

  it("月単位の取消、除却・売却、権限と締め", async () => {
    await fixture(async (tx, yearId) => {
      const a = await asset(tx, "除却品");
      const b = await asset(tx, "売却品");
      await setCompanyFeature(tx, "monthlyAdjustments", true, options);
      const viewer = "monthly-viewer@example.com";
      await tx.user.create({ data: { id: newId(), email: viewer, role: "viewer" } });
      await expect(postMonthlyDepreciation(tx, first, { actor: viewer })).rejects.toThrow("権限");
      await expect(
        postMonthlyInventory(tx, first, { ending: "1" }, { actor: viewer }),
      ).rejects.toThrow("権限");
      await expect(postMonthlyDepreciation(tx, "2023-03", options)).rejects.toThrow();
      await createFiscalYear(tx, { no: 8202, startDate: "2300-01-01", endDate: "2300-12-31" });
      await expect(postMonthlyDepreciation(tx, "2300-03", options)).rejects.toThrow();
      await expect(postMonthlyInventory(tx, "2300-03", { ending: "1" }, options)).rejects.toThrow();
      await postMonthlyDepreciation(tx, first, options);
      await setCompanyFeature(tx, "monthlyAdjustments", false, options);
      await voidMonthlyAdjustment(tx, first, "depreciation", "再計算", options);
      await setCompanyFeature(tx, "monthlyAdjustments", true, options);
      expect(await postMonthlyDepreciation(tx, first, options)).toHaveLength(2);
      await closeFiscalYearThrough(
        tx,
        yearId,
        { lockedThrough: "2022-04-30", reason: "" },
        options,
      );
      await expect(
        voidMonthlyAdjustment(tx, first, "depreciation", "取消", options),
      ).rejects.toThrow();
      await expect(postMonthlyInventory(tx, first, { ending: "100" }, options)).rejects.toThrow();
      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "bank" } });
      const removed = await disposeFixedAsset(tx, a.id, { date: "2022-05-15" }, options);
      const sold = await disposeFixedAsset(
        tx,
        b.id,
        { date: "2022-05-15", proceeds: "600000", walletId: wallet.id },
        options,
      );
      expect(removed.bookValue).toBe(575001n);
      expect(sold.bookValue).toBe(575001n);
      const net = async (id: string, code: string) =>
        (await getJournalEntryDetail(tx, id))!.lines
          .filter((line) => line.accountCode === code)
          .reduce((sum, line) => sum + (line.side === "debit" ? line.amount : -line.amount), 0n);
      expect(await net(removed.entry!.id, "5600")).toBe(575001n);
      expect(await net(sold.entry!.id, "4510")).toBe(-24999n);
      expect(
        (
          await loadDepreciationRows(
            tx,
            await tx.fiscalYear.findUniqueOrThrow({ where: { id: yearId } }),
          )
        ).map((row) => [row.amount, row.remaining]),
      ).toEqual([
        [25000n, 0n],
        [25000n, 0n],
      ]);
      expect((await loadMonthlyAdjustments(tx, "2022-06"))?.depreciation.rows).toHaveLength(0);
    });
  });

  it("棚卸の洗い替えと月別の売上原価", async () => {
    await fixture(async (tx, yearId) => {
      await addStandardAccounts(tx, ["1270", "5000", "5010", "5020"], options);
      const refs = await seededRefs(tx);
      const post = (
        code: string,
        amount: bigint,
        date: "2022-04-01" | "2022-05-20" | "2022-06-05",
      ) => {
        const line = {
          amount,
          segmentId: refs.segment("corporate"),
          taxCategoryCode: "na",
          taxAmount: 0n,
        };
        return postJournalEntryInTransaction(
          tx,
          {
            fiscalYearId: yearId,
            entryDate: date,
            kind: code === "1270" ? "opening" : "normal",
            sourceKind: "manual",
            description: "商品",
            lines: [
              { ...line, side: "debit", accountId: refs.account(code) },
              { ...line, side: "credit", accountId: refs.account("2000") },
            ],
          },
          options,
        );
      };
      await setCompanyFeature(tx, "monthlyAdjustments", true, options);
      await post("5000", 500n, "2022-04-01");
      await expect(postMonthlyInventory(tx, first, { ending: "0" }, options)).rejects.toThrow(
        "登録するもの",
      );
      await post("1270", 100n, "2022-04-01");
      const register = () => postMonthlyInventory(tx, first, { ending: "130" }, options);
      const entries = await register();
      expect(entries.map((entry) => entry.entryDate)).toEqual([
        "2022-04-30",
        "2022-04-30",
        "2022-05-01",
        "2022-05-01",
      ]);
      await expect(register()).rejects.toThrow("登録済み");
      for (const { id } of entries) {
        await expect(
          voidJournalEntryWithOpenDate(tx, id, { reason: "取消" }, options),
        ).rejects.toThrow("月次確認");
        await expect(
          voidJournalEntryInTransaction(tx, id, { reason: "取消", actor }),
        ).rejects.toThrow("月次確認");
      }
      const voucher = {
        entryDate: "2022-04-30",
        kind: "normal" as const,
        description: "商品",
        lines: [
          {
            side: "debit" as const,
            accountId: refs.account("5010"),
            amount: "100",
            taxCategoryCode: "na",
            segmentId: refs.segment("corporate"),
          },
          {
            side: "credit" as const,
            accountId: refs.account("1270"),
            amount: "100",
            taxCategoryCode: "na",
          },
        ],
      };
      await expect(
        postVoucherEntry(tx, voucher, { actor, copyFrom: entries[0]!.id }),
      ).rejects.toThrow("月次確認");
      await expect(
        correctJournalEntry(tx, entries[0]!.id, { reason: "訂正", replacement: voucher }, options),
      ).rejects.toThrow("月次確認");
      await voidMonthlyAdjustment(tx, first, "inventory", "再集計", options);
      await register();
      await post("5000", 300n, "2022-05-20");
      await postMonthlyInventory(tx, second, { ending: "170" }, options);
      await post("5000", 200n, "2022-06-05");
      expect((await loadMonthlyAdjustments(tx, second))?.inventory?.ending).toBe(170n);
      const cost = async (from: "2022-04-01" | "2022-05-01", to: "2022-04-30" | "2022-05-31") => {
        const lines = await tx.journalLine.findMany({
          where: {
            journalEntry: {
              fiscalYearId: yearId,
              entryDate: { gte: toDbDate(from), lte: toDbDate(to) },
            },
            account: { code: { in: ["5000", "5010", "5020"] } },
          },
        });
        return lines.reduce(
          (sum, line) => sum + (line.side === "debit" ? line.amount : -line.amount),
          0n,
        );
      };
      expect(await cost("2022-04-01", "2022-04-30")).toBe(100n + 500n - 130n);
      expect(await cost("2022-05-01", "2022-05-31")).toBe(130n + 300n - 170n);
      await startYearEnd(tx, yearId, {}, options);
      const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: yearId } });
      expect(await loadInventory(tx, year)).toMatchObject({
        opening: 100n,
        current: 100n,
        posted: false,
      });
      await postInventory(tx, yearId, { ending: "200" }, options);
      expect(await loadInventory(tx, year)).toMatchObject({
        current: 200n,
        posted: true,
        changed: false,
      });
    });
  });
});

async function prepaid(tx: Tx, overrides: Partial<SimpleEntryFormInput> = {}) {
  const refs = await seededRefs(tx);
  const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "bank" } });
  const partner = await tx.partner.findFirstOrThrow({ where: { isActive: true } });
  return postSimpleEntry(
    tx,
    {
      type: "expense",
      entryDate: "2022-04-12",
      description: "年間利用料",
      accountId: refs.account("5320"),
      counterpart: `wallet:${wallet.id}`,
      amount: "13200",
      taxCategoryCode: "purchase_10",
      segmentId: refs.segment("corporate"),
      partnerId: partner.id,
      schedule: { startMonth: first, months: 12 },
      ...overrides,
    } as SimpleEntryFormInput,
    options,
  );
}

describe.skipIf(!hasTestDatabase)("前払費用", () => {
  it.each(["exempt", "tax_inclusive", "tax_exclusive"] as const)(
    "計上日と仕入税額 %s",
    async (method) => {
      await fixture(async (tx, yearId) => {
        const exclusive = method === "tax_exclusive";
        await tx.fiscalYear.update({
          where: { id: yearId },
          data: {
            accountingMethod: exclusive ? "tax_exclusive" : "tax_inclusive",
            consumptionTax: method === "exempt" ? "exempt" : "general",
          },
        });
        const monthly = await prepaid(tx);
        const payment = await prepaid(tx, {
          schedule: { startMonth: first, months: 12, taxTiming: "at_payment" },
        });
        expect(monthly.lines[0]).toMatchObject({
          amount: 13200n,
          taxCategoryCode: "na",
          taxAmount: 0n,
        });
        expect(payment.lines[0]).toMatchObject({
          amount: exclusive ? 12000n : 13200n,
          taxCategoryCode: "purchase_10",
          taxAmount: 1200n,
        });
        const report = async () =>
          buildConsumptionTaxSummary(await loadFinancialStatementsSource(tx), yearId);
        expect((await report()).purchases.taxAmount).toBe(1200n);
        const preview = await loadMonthlyAdjustments(tx, first);
        expect(preview?.enabled).toBe(false);
        expect(preview?.prepaid?.total).toBe(exclusive ? 2100n : 2200n);
        const entries = await postMonthlyExpenses(tx, first, options);
        expect(
          entries
            .flatMap((entry) => entry.lines)
            .filter((line) => line.taxCategoryCode === "purchase_10"),
        ).toMatchObject([{ taxAmount: 100n, amount: exclusive ? 1000n : 1100n }]);
        expect((await report()).purchases.taxAmount).toBe(1300n);
        await expect(postMonthlyExpenses(tx, first, options)).rejects.toThrow("登録済み");
        await postMonthlyExpenses(tx, "2022-07", options);
        await expect(voidMonthlyAdjustment(tx, first, "prepaid", "取消", options)).rejects.toThrow(
          "後の月",
        );
        await expect(
          voidMonthlyAdjustment(tx, "2022-07", "prepaid", "", options),
        ).rejects.toThrow();
        await voidMonthlyAdjustment(tx, "2022-07", "prepaid", "再計算", options);
        expect((await report()).purchases.taxAmount).toBe(1300n);
        await closeFiscalYearThrough(
          tx,
          yearId,
          { lockedThrough: "2022-04-30", reason: "" },
          options,
        );
        await expect(
          voidMonthlyAdjustment(tx, first, "prepaid", "取消", options),
        ).rejects.toThrow();
      });
    },
  );
  it("期末の振替と翌期の取り崩し", async () => {
    await fixture(async (tx, yearId) => {
      await prepaid(tx, { amount: "36001", schedule: { startMonth: first, months: 36 } });
      await startYearEnd(tx, yearId, {}, options);
      const date = "2023-03-31";
      const preview = await loadExpenseSchedules(tx, date);
      await postYearEndExpenses(tx, yearId, options, preview!.proposals);
      expect((await loadExpenseSchedules(tx, date))?.move).toBe(12000n);
      await postYearEndExpenses(tx, yearId, options, 12000n);
      await expect(postYearEndExpenses(tx, yearId, options, 12000n)).rejects.toThrow();
      await voidYearEndExpenses(tx, yearId, "再計算", options);
      await postYearEndExpenses(tx, yearId, options, 12000n);
      await closeYear(tx, yearId, {}, options);
      await postMonthlyExpenses(tx, "2023-04", options);
      expect((await loadExpenseSchedules(tx, "2023-04-30"))?.rows[0]).toMatchObject({
        short: 11000n,
        long: 12001n,
        remaining: 23001n,
      });
    });
  });
  it.each(["expense", "refund"] as const)("解約と取消 %s", async (kind) => {
    await fixture(async (tx) => {
      await prepaid(tx);
      const row = (await loadMonthlyAdjustments(tx, first))!.prepaid!.rows[0]!;
      await cancelExpenseSchedule(tx, second, { scheduleId: row.scheduleId, kind }, options);
      expect((await loadMonthlyAdjustments(tx, second))?.prepaid?.rows[0]).toMatchObject({
        remaining: 0n,
        cancelled: true,
      });
      const trade = await tx.manualOpenTrade.findFirst({
        where: { journalEntry: { expensePostings: { some: { scheduleId: row.scheduleId } } } },
      });
      if (kind === "refund")
        expect(trade).toMatchObject({ amount: 11000n, balance: 11000n, direction: "receivable" });
      else expect(trade).toBeNull();
      await voidMonthlyAdjustment(tx, second, "prepaid", "訂正", options);
      expect((await loadMonthlyAdjustments(tx, second))?.prepaid?.rows[0]).toMatchObject({
        remaining: 13200n,
        cancelled: false,
      });
    });
  });
  it("明細の分割と訂正で元の行・取引先・明細を引き継ぐ", async () => {
    await fixture(async (tx) => {
      const refs = await seededRefs(tx);
      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "bank" } });
      const partner = await tx.partner.findFirstOrThrow({ where: { isActive: true } });
      const line = await tx.walletTransaction.create({
        data: {
          id: newId(),
          externalId: newId(),
          walletId: wallet.id,
          amount: -3300n,
          txnDate: toDbDate("2022-04-12"),
          descriptionRaw: "利用料",
        },
      });
      const detail = {
        accountId: refs.account("5320"),
        amount: "1100",
        taxCategoryCode: "purchase_10",
        segmentId: refs.segment("corporate"),
        description: "利用料",
        partnerId: partner.id,
      };
      const schedule = { startMonth: first, months: 2 };
      const result = await registerWalletTransaction(
        tx,
        line.id,
        {
          description: "利用料",
          partnerId: partner.id,
          lines: [detail, { ...detail, amount: "2200" }],
        },
        options,
      );
      const corrected = await attachExpenseSchedule(
        tx,
        result.entry.id,
        { lineNo: 2, schedule },
        options,
      );
      expect(
        await tx.walletTransaction.findUniqueOrThrow({ where: { id: line.id } }),
      ).toMatchObject({ journalEntryId: corrected.replacement.id });
      expect(corrected.replacement.lines[1]).toMatchObject({
        accountId: refs.account("1300"),
        partnerId: partner.id,
        amount: 2200n,
      });
      expect(corrected.replacement.lines[0]).toMatchObject({
        accountId: refs.account("5320"),
        amount: 1100n,
      });
      const next = await tx.walletTransaction.create({
        data: {
          id: newId(),
          externalId: newId(),
          walletId: wallet.id,
          amount: -3300n,
          txnDate: toDbDate("2022-04-15"),
          descriptionRaw: "利用料",
        },
      });
      await registerWalletTransaction(
        tx,
        next.id,
        {
          description: "利用料",
          partnerId: partner.id,
          lines: [
            { ...detail, schedule },
            { ...detail, amount: "2200", schedule },
          ],
        },
        options,
      );
      expect((await loadMonthlyAdjustments(tx, first))?.prepaid?.proposals).toHaveLength(3);
      await postMonthlyExpenses(tx, first, options);
      await expect(
        voidJournalEntryWithOpenDate(tx, corrected.replacement.id, { reason: "訂正" }, options),
      ).rejects.toThrow();
    });
  });
  it("税率の未設定は支払時でなく月次の登録を止める", async () => {
    await fixture(async (tx) => {
      await prepaid(tx, { taxCategoryCode: "purchase_10_ni" });
      await expect(postMonthlyExpenses(tx, first, options)).rejects.toThrow();
      expect(await tx.expenseSchedulePosting.count()).toBe(0);
    });
  });
  it("反対仕訳による訂正と手入力の差額", async () => {
    await fixture(async (tx) => {
      const entry = await prepaid(tx, { schedule: undefined });
      const input = { lineNo: 1, schedule: { startMonth: first, months: 12 } };
      const corrected = await attachExpenseSchedule(tx, entry.id, input, options);
      expect(corrected.reversal.reversalOfId).toBe(entry.id);
      expect(corrected.replacement.lines[0]).toMatchObject({
        partnerId: entry.lines[0]?.partnerId,
        amount: 13200n,
      });
      await expect(attachExpenseSchedule(tx, entry.id, input, options)).rejects.toThrow();
      const refs = await seededRefs(tx);
      await prepaid(tx, {
        accountId: refs.account("1300"),
        taxCategoryCode: "na",
        schedule: undefined,
        amount: "500",
      });
      expect(
        (await loadMonthlyAdjustments(tx, first))?.prepaid?.balances.find(
          (row) => row.code === "1300",
        )?.difference,
      ).toBe(500n);
      await expect(
        postMonthlyExpenses(tx, first, options, [{ scheduleId: "invalid", amount: 1n }]),
      ).rejects.toThrow();
      await expect(prepaid(tx, { schedule: { startMonth: first, months: 1 } })).rejects.toThrow();
    });
  });
});
