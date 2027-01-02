// Requires features: customers deal-profit invoicing
import { describe, expect, it, vi } from "vitest";
import {
  attachDealTargets,
  captureCashPlanMonthStart,
  createCustomer,
  createDeal,
  createInvoiceDraft,
  createPartner,
  createRecurringInvoice,
  createRecurringInvoiceDraft,
  createRecurringItem,
  createWallet,
  freezeBudget,
  issueInvoice,
  loadCashPlan,
  loadFrozenBudget,
  markInvoiceSent,
  orderLines,
  previewBudget,
  recordInvoicePayment,
  saveCashPlanLine,
  saveDealOrder,
  setCompanyFeature,
  setDealStageInOutlook,
  setRecurringItemCountSeparately,
  settleCashPlanLine,
} from "../src";
import { featureColumns } from "../src/company-features";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const owner = { actor: "owner@example.com" };
const day = "2042-05-12" as const;
const title = "架空の案件名・見込み試験";
const customerName = "架空の顧客名・見込み試験";
async function setup(tx: Tx) {
  await setCompanyFeature(tx, "customers", true, owner);
  await setCompanyFeature(tx, "dealProfit", true, owner);
  await setCompanyFeature(tx, "invoicing", true, owner);
  const year = await createFiscalYear(tx, {
    no: 71201,
    startDate: "2042-04-01",
    endDate: "2043-03-31",
    tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
  });
  const customer = await createCustomer(tx, { kind: "company", name: customerName }, owner);
  const partner = await createPartner(tx, { name: "架空の請求先", kind: "customer" }, owner);
  await tx.customer.update({ where: { id: customer.id }, data: { partnerId: partner.id } });
  const wallet = await createWallet(tx, { name: "架空の預金口座", kind: "bank" }, owner);
  const stage = await tx.dealStage.findFirstOrThrow({ where: { kind: "open", name: "見積提出" } });
  await setDealStageInOutlook(tx, stage.id, true, owner);
  const deal = await createDeal(
    tx,
    customer.id,
    { title, stageId: stage.id, amount: "1000000", expectedOn: "2042-06-15" },
    owner,
  );
  const read = (prospects = false, customerDetail = false) =>
    loadCashPlan(tx, day, undefined, 12, { prospects, customerDetail });
  return { tx, deal, customer, partner, wallet, year, read };
}
async function scenario(run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const rollback = new Error("rollback");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(day + "T00:00:00Z"));
  try {
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          await tx.cashPlanLine.updateMany({ data: { deletedAt: new Date() } });
          await tx.recurringInvoice.updateMany({ data: { isActive: false } });
          await tx.recurringItem.updateMany({ data: { isActive: false } });
          const user = await tx.user.findFirstOrThrow({ where: { email: owner.actor } });
          await tx.deal.updateMany({
            where: { deletedAt: null },
            data: { deletedAt: new Date(), deletedById: user.id },
          });
          await run(await setup(tx));
          throw rollback;
        },
        { timeout: 60000 },
      ),
    ).rejects.toBe(rollback);
  } finally {
    vi.useRealTimers();
  }
}

function createTemplate(tx: Tx, partnerId: string, startDate: typeof day | "2042-04-12") {
  return createRecurringInvoice(
    tx,
    {
      name: "架空の定期請求",
      partnerId,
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
      dueMonths: startDate === day ? "1" : "0",
      dueDay: "20",
      startDate,
      endDate: startDate === day ? "2042-06-30" : "2042-04-30",
    },
    { ...owner, today: day },
  );
}
describe.skipIf(!hasTestDatabase)("収支の見込み", () => {
  it("発注残は税抜の原価と税込の支払額を分ける", () =>
    scenario(async ({ tx, deal, read }) => {
      await saveDealOrder(
        tx,
        deal.id,
        {
          title,
          orderedOn: day,
          dueOn: "2042-05-20",
          lines: [
            {
              kind: "amount",
              name: "制作",
              unit: "式",
              quantity: "1",
              unitPrice: "1000000",
              taxCategoryCode: "sales_10",
            },
          ],
        },
        owner,
      );
      const vendor = await createPartner(tx, { name: "架空の仕入先", kind: "vendor" }, owner);
      const draft = await createInvoiceDraft(
        tx,
        {
          docType: "purchase_order",
          partnerId: vendor.id,
          title: "架空の発注",
          issueDate: day,
          dueDate: "2042-06-30",
          deliveryDeadline: "2042-05-31",
          deliveryPlace: "架空の倉庫",
          paymentMethod: "cash",
          pricesIncludeTax: false,
          note: "",
          revenueAccountId: "",
          segmentId: "",
          sourceInvoiceId: "",
          lines: [
            {
              date: "",
              name: "資材",
              quantity: "1",
              unit: "式",
              unitPrice: "100000",
              taxCategoryCode: "sales_10",
            },
          ],
        },
        owner,
      );
      const order = await issueInvoice(tx, draft.id, owner);
      await markInvoiceSent(tx, order.id, { sentTo: "郵送" }, owner);
      await attachDealTargets(tx, deal.id, [{ kind: "invoice", id: order.id }], owner);
      const moves = (await read(false, true)).view.movements.filter(
        (move) => move.layer === "orderCost",
      );
      expect(moves).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ profitMonth: null, cashMonth: "2042-06", amount: -110000n }),
          expect.objectContaining({ profitMonth: "2042-05", profit: -100000n }),
        ]),
      );
    }));
  it("受注から分割請求、入金まで売上の合計を保つ", () =>
    scenario(async ({ tx, deal, partner, wallet, read }) => {
      const line = {
        kind: "amount" as const,
        name: "架空の制作",
        unit: "式",
        quantity: "10",
        unitPrice: "100000",
        taxCategoryCode: "sales_10",
      };
      const order = await saveDealOrder(
        tx,
        deal.id,
        { title, orderedOn: day, dueOn: "2042-05-31", lines: [line] },
        owner,
      );
      const orderLineId = orderLines(order.lines)[0]!.id;
      const issue = async (quantity: string) => {
        const draft = await createInvoiceDraft(
          tx,
          {
            docType: "invoice",
            partnerId: partner.id,
            title: "架空の請求",
            issueDate: day,
            dueDate: "2042-06-30",
            pricesIncludeTax: false,
            note: "",
            revenueAccountId: "",
            segmentId: "",
            sourceInvoiceId: "",
            dealOrderId: order.id,
            lines: [{ ...line, date: "", quantity, orderLineId }],
          },
          owner,
        );
        return issueInvoice(tx, draft.id, owner);
      };
      const sales = async () =>
        (await read()).view.columns.reduce((sum, col) => sum + col.income, 0n);
      const initial = await sales();
      const hidden = await read();
      expect(hidden.view.movements.find((m) => m.layer === "order")?.item).toBeUndefined();
      expect(
        (await read(false, true)).view.movements.find((m) => m.layer === "order")?.item?.label,
      ).toBe(title);
      expect((await read()).view.movements.find((m) => m.layer === "order")?.profit).toBe(
        1_000_000n,
      );
      const first = await issue("4");
      expect(await sales()).toBe(initial);
      const second = await issue("6");
      expect(await sales()).toBe(initial);
      for (const invoice of [first, second]) {
        await recordInvoicePayment(
          tx,
          invoice.id,
          { paidOn: day, amount: String(invoice.total), walletId: wallet.id },
          owner,
        );
        expect(await sales()).toBe(initial);
      }
    }));
  it("前受金の請求、入金、充当の各段で現預金と入金の合計を保つ", () =>
    scenario(async ({ tx, deal, partner, wallet, read }) => {
      const order = await saveDealOrder(
        tx,
        deal.id,
        {
          title,
          orderedOn: day,
          dueOn: day,
          lines: [
            {
              kind: "amount",
              name: "制作",
              unit: "式",
              quantity: "1",
              unitPrice: "1000000",
              taxCategoryCode: "sales_10",
            },
          ],
        },
        owner,
      );
      const base = await read();
      const incoming = (plan: typeof base) =>
        plan.opening + plan.view.columns.reduce((sum, col) => sum + col.cashIn, 0n);
      const expected = incoming(base);
      const draft = {
        docType: "invoice" as const,
        partnerId: partner.id,
        title,
        issueDate: day,
        dueDate: "2042-06-30",
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [
          {
            kind: "amount" as const,
            name: "着手金",
            date: "",
            quantity: "1",
            unit: "式",
            unitPrice: "330000",
            taxCategoryCode: "sales_10",
          },
        ],
        pricesIncludeTax: true,
      };
      const advance = await issueInvoice(
        tx,
        (await createInvoiceDraft(tx, { ...draft, advance: true }, owner)).id,
        owner,
      );
      await attachDealTargets(tx, deal.id, [{ kind: "invoice", id: advance.id }], owner);
      const unpaid = await read();
      expect(unpaid.view.movements.find((move) => move.layer === "order")?.amount).toBe(770_000n);
      expect(incoming(unpaid)).toBe(expected);
      await recordInvoicePayment(
        tx,
        advance.id,
        { paidOn: day, amount: "330000", walletId: wallet.id },
        owner,
      );
      expect(incoming(await read())).toBe(expected);
      const delivery = await createInvoiceDraft(
        tx,
        {
          ...draft,
          dealOrderId: order.id,
          pricesIncludeTax: false,
          lines: [
            {
              ...draft.lines[0]!,
              name: "制作",
              unitPrice: "1000000",
              orderLineId: orderLines(order.lines)[0]!.id,
            },
          ],
          advances: [{ invoiceId: advance.id, amount: "330000" }],
        },
        owner,
      );
      await issueInvoice(tx, delivery.id, owner);
      expect(incoming(await read())).toBe(expected);
      expect(expected - base.opening).toBe(1_100_000n);
    }));
  it("全機能が切で手入力が無いときは切替によらず同じ", () =>
    scenario(async ({ tx, read }) => {
      await tx.company.updateMany({
        data: Object.fromEntries(Object.keys(featureColumns).map((key) => [key, false])),
      });
      const off = await read();
      expect(off.lines).toEqual([]);
      expect(off.view.movements.every((move) => !move.layer)).toBe(true);
      expect((await read(true)).view).toEqual(off.view);
    }));
  it("前月の下書きを今月に置き、受注残からも引く", () =>
    scenario(async ({ tx, deal, partner, read }) => {
      await saveDealOrder(
        tx,
        deal.id,
        { title, orderedOn: "2042-04-01", dueOn: day, amount: "100000", taxAmount: "10000" },
        owner,
      );
      const template = await createTemplate(tx, partner.id, "2042-04-12");
      await attachDealTargets(tx, deal.id, [{ kind: "recurring", id: template.id }], owner);
      await createRecurringInvoiceDraft(
        tx,
        { recurringInvoiceId: template.id, month: "2042-04" },
        { ...owner, today: day },
      );
      const plan = await read(false, true);
      expect(plan.view.movements.filter((m) => m.layer)).toMatchObject([
        {
          layer: "recurring",
          profitMonth: "2042-05",
          cashMonth: "2042-05",
          profit: 100_000n,
          amount: 110_000n,
          item: { date: day },
        },
      ]);
    }));
  it("定期請求の計上日、期限、税と合計を下書きと照合し、発行後も定期取引を除く", () =>
    scenario(async ({ tx, partner, wallet, read }) => {
      const template = await createTemplate(tx, partner.id, day);
      const item = await createRecurringItem(
        tx,
        {
          name: "架空の定期取引",
          partnerId: partner.id,
          accountId: (await seededRefs(tx)).account("4040"),
          walletId: wallet.id,
          amount: "110000",
          frequency: "monthly",
          dayOfMonth: "20",
          direction: "deposit",
          startDate: day,
          endDate: "2042-06-30",
        },
        owner,
      );
      const before = await read(false, true);
      const move = before.view.movements.find(
        (m) => m.layer === "recurring" && m.profitMonth === "2042-05",
      )!;
      expect(before.recurringInvoiceOverlap).toContain(item.name);
      expect(before.view.movements.some((m) => m.name === item.name)).toBe(false);
      const { invoice } = await createRecurringInvoiceDraft(
        tx,
        { recurringInvoiceId: template.id, month: "2042-05" },
        { ...owner, today: day },
      );
      expect(move.item?.date).toBe(invoice.issueDate);
      expect(move.cashMonth).toBe(invoice.dueDate?.slice(0, 7));
      expect(invoice.dueDate).toBe("2042-06-20");
      expect(move.amount).toBe(invoice.total);
      expect(move.amount - move.profit).toBe(10_000n);
      expect((await read()).view.movements.filter((m) => m.layer === "recurring")).toHaveLength(2);
      await issueInvoice(tx, invoice.id, owner);
      const issued = await read();
      expect(issued.view.movements.filter((m) => m.layer === "recurring")).toHaveLength(1);
      expect(issued.view.movements.some((m) => m.name === item.name)).toBe(false);
      await setRecurringItemCountSeparately(tx, item.id, true, owner);
      expect((await read()).view.movements.some((m) => m.name === item.name)).toBe(true);
    }));
  it("両方の見方から案件情報を隠し、機能の組み合わせを反映する", () =>
    scenario(async ({ tx, deal, customer, read }) => {
      const hidden = await read(true);
      const json = JSON.stringify(hidden, (_, v: unknown) =>
        typeof v === "bigint" ? String(v) : v,
      );
      for (const value of [title, customerName, deal.id, customer.id])
        expect(json).not.toContain(value);
      expect(hidden.view.movements.find((m) => m.layer === "prospect")?.item).toBeUndefined();
      expect(
        (await read(true, true)).view.movements.find((m) => m.layer === "prospect")?.item?.label,
      ).toBe(title);
      await setCompanyFeature(tx, "dealProfit", false, owner);
      await setCompanyFeature(tx, "invoicing", false, owner);
      expect((await read(true)).view.movements.filter((m) => m.layer).map((m) => m.layer)).toEqual([
        "prospect",
      ]);
      const plan = await read();
      expect(plan.view.movements.every((m) => !m.layer)).toBe(true);
      await setCompanyFeature(tx, "customers", false, owner);
      expect((await read(true)).view).toEqual(plan.view);
    }));
  it("月末と予算に商談を入れず、済みの変更は古い版を断る", () =>
    scenario(async ({ tx, year, read }) => {
      const id = await saveCashPlanLine(
        tx,
        null,
        {
          kind: "sale",
          name: "架空の予定",
          amount: "10000",
          direction: "in",
          startMonth: "2042-05",
          endMonth: "2042-06",
          growthYen: "0",
          growthBps: 0,
          timing: 0,
          accountId: null,
          segmentId: null,
          partnerId: null,
          counterparty: null,
          insured: false,
        },
        owner,
      );
      const plan = await read();
      const updatedAt = plan.lines.find((line) => line.id === id)!.updatedAt;
      await settleCashPlanLine(tx, id, "2042-05", updatedAt, owner);
      await expect(settleCashPlanLine(tx, id, null, updatedAt, owner)).rejects.toThrow("更新");
      await settleCashPlanLine(
        tx,
        id,
        null,
        (await read()).lines.find((line) => line.id === id)!.updatedAt,
        owner,
      );
      const budget = await previewBudget(tx, year.no);
      await freezeBudget(tx, year.no, budget.signature, owner);
      const frozen = await loadFrozenBudget(tx, year.id);
      expect(frozen.reduce((sum, row) => sum + row.amount, 0n)).toBe(20_000n);
      const now = new Date("2042-05-31T14:55:00Z");
      vi.setSystemTime(now);
      const before = await loadCashPlan(tx, "2042-05-31", undefined, 13, { payrollDetail: true });
      expect(await captureCashPlanMonthStart(tx, now)).toBe(true);
      const saved = await tx.cashPlanVersion.findFirstOrThrow({
        where: { planId: plan.planId!, kind: "month_start", key: "2042-06" },
      });
      expect(saved.values).toEqual({
        closing: String(before.certainView.columns.find((col) => col.key === "2042-06")!.closing),
      });
    }));
});
