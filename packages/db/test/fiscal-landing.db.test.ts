// Requires features: customers deal-profit invoicing
import { describe, expect, it, vi } from "vitest";
import {
  createCustomer,
  createDeal,
  createInvoiceDraft,
  createPartner,
  createRecurringInvoice,
  createRecurringItem,
  createWallet,
  freezeBudget,
  issueInvoice,
  loadCashPlan,
  loadFrozenBudget,
  loadReportSource,
  postMonthlyDepreciation,
  previewBudget,
  registerFixedAsset,
  saveCashPlanLine,
  saveDealOrder,
  setCompanyFeature,
  setDealStageInOutlook,
  toDbDate,
  voidMonthlyAdjustment,
} from "../src";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const owner = { actor: "owner@example.com" };
const today = "2046-08-15";
const line = {
  kind: "sale" as const,
  name: "架空の予定",
  direction: "in" as const,
  amount: "10000",
  startMonth: "2046-08",
  endMonth: null,
  growthYen: "0",
  growthBps: 0,
  timing: 0,
  accountId: null,
  segmentId: null,
  partnerId: null,
  counterparty: null,
  insured: false,
};

async function scenario(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("rollback");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(today + "T00:00:00Z"));
  try {
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          await tx.cashPlanLine.updateMany({ data: { deletedAt: new Date() } });
          await tx.cashPlan.updateMany({ data: { startedOn: toDbDate(today) } });
          await tx.recurringItem.updateMany({ data: { isActive: false } });
          await tx.recurringInvoice.updateMany({ data: { isActive: false } });
          const user = await tx.user.findFirstOrThrow({ where: { email: owner.actor } });
          await tx.deal.updateMany({
            where: { deletedAt: null },
            data: { deletedAt: new Date(), deletedById: user.id },
          });
          for (const feature of ["customers", "dealProfit", "invoicing"] as const)
            await setCompanyFeature(tx, feature, true, owner);
          await run(tx);
          throw rollback;
        },
        { timeout: 60000 },
      ),
    ).rejects.toBe(rollback);
  } finally {
    vi.useRealTimers();
  }
}

async function setup(tx: Tx) {
  const year = await createFiscalYear(tx, {
    no: 71301,
    startDate: "2046-04-01",
    endDate: "2047-03-31",
    tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
  });
  const wallet = await createWallet(tx, { name: "架空の口座", kind: "bank" }, owner);
  const partner = await createPartner(tx, { name: "架空の請求先", kind: "customer" }, owner);
  const refs = await seededRefs(tx);
  return { year, wallet, partner, refs };
}
describe.skipIf(!hasTestDatabase)("今期の着地", () => {
  it("月次の登録と取消を引いた残額を配り、手入力と予算にも反映する", () =>
    scenario(async (tx) => {
      const { year, wallet, refs } = await setup(tx);
      await setCompanyFeature(tx, "monthlyAdjustments", true, owner);
      await registerFixedAsset(
        tx,
        {
          source: "purchase",
          counterpart: "wallet:" + wallet.id,
          entryDate: "2046-04-01",
          amount: "2640000",
          taxCategoryCode: "purchase_10",
          accountId: refs.account("1510"),
          name: "架空の備品",
          method: "declining_balance",
          usefulLifeYears: "4",
          segmentId: "",
          note: "",
        },
        owner,
      );
      await postMonthlyDepreciation(tx, "2046-07", owner);
      await voidMonthlyAdjustment(tx, "2046-07", "depreciation", "取消", owner);
      await postMonthlyDepreciation(tx, "2046-07", owner);
      const accountId = refs.account("5460");
      const id = await saveCashPlanLine(
        tx,
        null,
        { ...line, kind: "once", direction: "out", accountId },
        owner,
      );
      const plan = await loadCashPlan(tx);
      const moves = plan.view.movements.filter((m) => m.key === "depreciation");
      expect(moves.map((m) => m.profitMonth)).toEqual([
        "2046-08",
        "2046-09",
        "2046-10",
        "2046-11",
        "2046-12",
        "2047-01",
        "2047-02",
        "2047-03",
      ]);
      expect(
        moves.every(
          (m) =>
            m.profit === -100000n &&
            m.amount === 0n &&
            m.cashMonth === null &&
            m.accountId === accountId,
        ),
      ).toBe(true);
      expect(plan.overlaps["manual:" + id]).toEqual(["2046-08"]);
      expect(plan.landing?.profit.certain).toBe(plan.landing!.booked.profit - 810000n);
      const preview = await previewBudget(tx, year.no);
      await freezeBudget(tx, year.no, preview.signature, owner);
      const rows = await loadFrozenBudget(tx, year.id);
      expect(
        rows
          .filter((row) => row.accountId === accountId)
          .reduce((sum, row) => sum + row.amount, 0n),
      ).toBe(810000n);
      await setCompanyFeature(tx, "monthlyAdjustments", false, owner);
      expect(
        (await loadCashPlan(tx)).view.movements.filter((m) => m.key === "depreciation"),
      ).toMatchObject([{ profitMonth: "2047-03", profit: -800000n }]);
    }));

  it("12か月の表を保ち、期末までの残高だけを延長する", () =>
    scenario(async (tx) => {
      const { partner, wallet, refs } = await setup(tx);
      await saveCashPlanLine(tx, null, { ...line, partnerId: partner.id }, owner);
      await tx.cashPlan.updateMany({ data: { startedOn: toDbDate("2045-10-01") } });
      await createRecurringItem(
        tx,
        {
          name: "架空の定期取引",
          partnerId: partner.id,
          accountId: refs.account("4040"),
          walletId: wallet.id,
          amount: "110000",
          frequency: "monthly",
          dayOfMonth: "20",
          direction: "deposit",
          startDate: today,
          endDate: "2046-11-30",
        },
        owner,
      );
      await createRecurringInvoice(
        tx,
        {
          name: "架空の定期請求",
          partnerId: partner.id,
          title: "保守",
          pricesIncludeTax: false,
          note: "",
          revenueAccountId: "",
          segmentId: "",
          lines: [
            {
              name: "保守",
              quantity: "1",
              unit: "月",
              unitPrice: "100000",
              taxCategoryCode: "sales_10",
            },
          ],
          frequency: "monthly",
          issueDay: "12",
          targetMonthOffset: "0",
          dueMonths: "1",
          dueDay: "20",
          startDate: "2046-10-12",
          endDate: "2046-11-30",
        },
        { ...owner, today },
      );
      const source = await loadReportSource(tx);
      const baseline = await loadCashPlan(tx, today, {
        ...source,
        fiscalYears: source.fiscalYears.filter((y) => y.endDate < today),
      });
      expect(baseline.landing).toBeNull();
      const short = await loadCashPlan(tx, today, source);
      expect(short.end).toBe("2046-09-30");
      for (const key of [
        "certainView",
        "prospectView",
        "undated",
        "prospectsWithoutDate",
        "recurringInvoiceOverlap",
        "suppressed",
        "contractOverlap",
        "overlaps",
        "excludedReceipts",
      ] as const) {
        expect(short[key]).toEqual(baseline[key]);
      }
      expect(short.recurringInvoiceOverlap).toEqual([]);
      const long = await loadCashPlan(tx, today, source, 18);
      expect(long.recurringInvoiceOverlap).toEqual(["架空の定期取引"]);
      expect(long.overlaps).not.toEqual(short.overlaps);
      expect(short.landing?.cash.certain).toBe(long.certainView.final);
      expect(short.landing?.cash.withProspects).toBe(long.prospectView.final);
      expect(short.landing?.cash.certain).toBe(long.landing?.cash.certain);
      expect(short.landing?.cash.certain).not.toBe(short.certainView.final);
    }));

  it("期限超過と期限なしの未入金は残高に加えず件数と額を知らせる", () =>
    scenario(async (tx) => {
      const { partner } = await setup(tx);
      const before = await loadCashPlan(tx);
      for (const dueDate of ["2046-08-12", ""]) {
        const draft = await createInvoiceDraft(
          tx,
          {
            docType: "invoice",
            partnerId: partner.id,
            title: "架空の請求",
            issueDate: "2046-08-01",
            dueDate,
            pricesIncludeTax: false,
            note: "",
            revenueAccountId: "",
            segmentId: "",
            sourceInvoiceId: "",
            lines: [
              {
                kind: "amount",
                name: "制作",
                unit: "式",
                quantity: "1",
                unitPrice: "100000",
                taxCategoryCode: "sales_10",
                date: "",
              },
            ],
          },
          owner,
        );
        await issueInvoice(tx, draft.id, owner);
      }
      const plan = await loadCashPlan(tx);
      expect(plan.excludedReceipts).toEqual({
        count: before.excludedReceipts.count + 2,
        amount: before.excludedReceipts.amount + 220000n,
      });
      expect(plan.landing?.cash.certain).toBe(before.landing?.cash.certain);
      expect(plan.landing?.cash.certain).toBe(
        plan.view.columns.find((c) => c.key === "2047-03")?.closing,
      );
      expect(plan.landing?.booked.sales).toBe(before.landing!.booked.sales + 200000n);
    }));

  it("商談の選択と層を版に残し、旧版も読み取る", () =>
    scenario(async (tx) => {
      const { year, partner, refs } = await setup(tx);
      const customer = await createCustomer(tx, { kind: "company", name: "架空の顧客" }, owner);
      await tx.customer.update({ where: { id: customer.id }, data: { partnerId: partner.id } });
      const stage = await tx.dealStage.findFirstOrThrow({
        where: { kind: "open", name: "見積提出" },
      });
      await setDealStageInOutlook(tx, stage.id, true, owner);
      const deal = (title: string) =>
        createDeal(
          tx,
          customer.id,
          { title, stageId: stage.id, amount: "1000000", expectedOn: "2046-09-15" },
          owner,
        );
      await deal("架空の商談");
      const order = await deal("架空の受注");
      await saveDealOrder(
        tx,
        order.id,
        {
          title: "架空の受注",
          orderedOn: today,
          dueOn: "2046-09-15",
          amount: "1000000",
          taxAmount: "100000",
        },
        owner,
      );
      await saveCashPlanLine(tx, null, { ...line, endMonth: "2046-08" }, owner);
      const plan = await loadCashPlan(tx);
      const old = [
        { month: "2046-08", accountId: refs.account("4040"), segmentId: null, amount: "123" },
      ];
      await tx.cashPlanVersion.create({
        data: {
          id: "old-budget-713",
          planId: plan.planId!,
          kind: "budget",
          key: year.id,
          values: old,
          createdAt: new Date("2046-08-01"),
        },
      });
      expect(await loadFrozenBudget(tx, year.id)).toEqual([{ ...old[0], amount: 123n }]);
      expect((await loadCashPlan(tx)).landing?.sales.comparison).toEqual({
        kind: "budget",
        from: "2046-08",
        amount: 123n,
      });
      const certain = await previewBudget(tx, year.no);
      const all = await previewBudget(tx, year.no, { prospects: true });
      await expect(
        freezeBudget(tx, year.no, certain.signature, { ...owner, prospects: true }),
      ).rejects.toThrow("計画が更新されました");
      await expect(freezeBudget(tx, year.no, all.signature, owner)).rejects.toThrow(
        "計画が更新されました",
      );
      await freezeBudget(tx, year.no, certain.signature, owner);
      const first = await loadFrozenBudget(tx, year.id);
      expect(first.map((row) => [row.layer, row.amount])).toEqual([
        [undefined, 10000n],
        ["order", 1000000n],
      ]);
      await freezeBudget(tx, year.no, all.signature, { ...owner, prospects: true });
      const second = await loadFrozenBudget(tx, year.id);
      expect(second.map((row) => [row.layer, row.amount])).toEqual([
        [undefined, 10000n],
        ["order", 1000000n],
        ["prospect", 1000000n],
      ]);
      expect(certain.sales).toBe("1010000");
      expect(all.sales).toBe("2010000");
      expect((await loadCashPlan(tx)).landing?.sales.comparison).toEqual({
        kind: "budget",
        from: "2046-08",
        amount: 2010000n,
      });
    }));
});
