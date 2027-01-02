// Requires features: customers deal-profit invoicing books
import { describe, it, expect } from "vitest";
import {
  attachDealTargets,
  cancelInvoicePayment,
  createCustomer,
  createDeal,
  createInvoiceDraft,
  createPartner,
  createWallet,
  divideDealTarget,
  eraseCustomer,
  getCustomerBilling,
  getDealProfitWithBilling,
  getInvoiceDetail,
  getTargetDeals,
  issueInvoice,
  linkCustomerPartner,
  listSales,
  newId,
  orderLines,
  recordInvoicePayment,
  saveDealOrder,
  setCompanyFeature,
  todayInJapan,
  voidInvoice,
  type Tx,
  type InvoiceDraftInput,
} from "../src";
import { toDbDate } from "../src/dates";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";
const owner = { actor: "owner@example.com" };
const day = "2027-05-12";
const rollback = new Error("rollback");
const item = {
  kind: "amount" as const,
  name: "架空の部品",
  unit: "個",
  quantity: "10",
  unitPrice: "100",
  taxCategoryCode: "sales_10",
};
const getDealBilling = async (tx: Tx, id: string) =>
  (await getDealProfitWithBilling(tx, id)).billing;
async function setup(tx: Tx) {
  await setCompanyFeature(tx, "customers", true, owner);
  await setCompanyFeature(tx, "dealProfit", true, owner);
  const refs = await seededRefs(tx);
  await createFiscalYear(tx, {
    no: 8638,
    startDate: "2027-04-01",
    endDate: "2028-03-31",
    tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
  });
  const customer = (name: string) => createCustomer(tx, { kind: "company", name }, owner);
  const partner = (name: string) => createPartner(tx, { kind: "customer", name }, owner);
  const head = await customer("架空の本社");
  const shop = await customer("架空の店舗");
  const branch = await customer("架空の支店");
  const a = await createDeal(tx, shop.id, { title: "店舗の制作" }, owner);
  const b = await createDeal(tx, branch.id, { title: "支店の制作" }, owner);
  const buyer = await partner("架空の請求先");
  const wallet = await createWallet(tx, { name: "架空の預金", kind: "bank" }, owner);
  const link = (row: { id: string; revision: number }, id: string | null) =>
    linkCustomerPartner(tx, { customerId: row.id, expectedRevision: row.revision }, id, owner);
  const draft = (changes: Partial<InvoiceDraftInput> = {}) =>
    createInvoiceDraft(
      tx,
      {
        partnerId: buyer.id,
        docType: "invoice",
        title: "架空の制作",
        issueDate: day,
        dueDate: "2027-06-12",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [{ ...item, quantity: "1", unitPrice: "101" }],
        ...changes,
      },
      owner,
    );
  const issue = async (changes: Partial<InvoiceDraftInput> = {}) =>
    issueInvoice(tx, (await draft(changes)).id, owner);
  return { tx, refs, head, shop, branch, a, b, buyer, wallet, link, partner, draft, issue };
}
async function scenario(run: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await run(await setup(tx));
        throw rollback;
      },
      { timeout: 60000 },
    ),
  ).rejects.toBe(rollback);
}
describe.skipIf(!hasTestDatabase)("顧客と案件の請求と入金", () => {
  it("本社宛の請求を二つの店に割り振り、売掛・手数料・取消・下書き・無効を一覧と照合する", () =>
    scenario(async ({ tx, refs, head, shop, branch, a, b, buyer, wallet, link, draft, issue }) => {
      const sales = async () =>
        (await listSales(tx, { type: "invoice", queue: "all", page: 1, today: todayInJapan() }))
          .unpaidAmount;
      const before = await sales();
      await link(head, buyer.id);
      const invoice = await issue();
      const [mark] = await attachDealTargets(
        tx,
        a.id,
        [{ kind: "invoice", id: invoice.id }],
        owner,
      );
      await divideDealTarget(
        tx,
        a.id,
        { id: mark!.id, amount: "50", otherDealId: b.id, otherAmount: "51" },
        owner,
      );
      await recordInvoicePayment(
        tx,
        invoice.id,
        { walletId: wallet.id, paidOn: day, amount: "40", fee: "1", walletTransactionId: "" },
        owner,
      );
      const manual = await tx.manualOpenTrade.create({
        data: {
          id: newId(),
          direction: "receivable",
          partnerId: buyer.id,
          occurredOn: toDbDate(day),
          dueDate: toDbDate(day),
          title: "架空の売掛",
          accountId: refs.account("1200"),
          amount: 130n,
          balance: 130n,
        },
      });
      const pending = await draft();
      const voided = await issue();
      await voidInvoice(tx, voided.id, { reason: "取消" }, owner);
      const loose = await issue({
        partnerId: (await createPartner(tx, { kind: "customer", name: "架空の未接続先" }, owner))
          .id,
      });
      const bills = async () => {
        const all = [];
        for (const { id } of [shop, branch, head]) all.push((await getCustomerBilling(tx, id))!);
        return all;
      };
      const [first, second, company] = await bills();
      expect(first!.rows[0]).toMatchObject({
        id: invoice.id,
        showRecipient: true,
        paidOn: day,
        deals: ["店舗の制作"],
      });
      expect(second!.rows[0]).toMatchObject({
        id: invoice.id,
        showRecipient: true,
        deals: ["支店の制作"],
      });
      expect(company!.rows.map((row) => row.id).sort()).toEqual([manual.id, pending.id].sort());
      expect(company!.totals).toMatchObject({ billed: 130n, unpaid: 130n });
      expect(first!.totals.paid + second!.totals.paid).toBe(41n);
      expect(first!.totals.billed + second!.totals.billed).toBe(invoice.total);
      expect((await getDealBilling(tx, a.id))!.totals).toEqual(first!.totals);
      expect((await getTargetDeals(tx, { kind: "invoice", id: invoice.id }))?.recipient?.id).toBe(
        head.id,
      );
      const reconcile = async () =>
        expect(
          (await bills()).reduce((sum, bill) => sum + bill.totals.unpaid, loose.total + before),
        ).toBe(await sales());
      await reconcile();
      const detail = await getInvoiceDetail(tx, invoice.id, { today: day });
      await cancelInvoicePayment(
        tx,
        invoice.id,
        { paymentId: detail!.payments[0]!.id, reason: "取消" },
        owner,
      );
      expect((await getDealBilling(tx, a.id))!.totals.paid).toBe(0n);
      await reconcile();
    }));
  it("統合した取引先の請求を引き継ぎ、つなぎ替え・外しと版を確認する", () =>
    scenario(async ({ tx, head, shop, buyer, link, partner, issue }) => {
      await link(head, buyer.id);
      const invoice = await issue();
      const master = await partner("架空の統合先");
      await tx.partner.update({
        where: { id: buyer.id },
        data: { isActive: false, mergedIntoId: master.id },
      });
      const current = async () => tx.customer.findUniqueOrThrow({ where: { id: head.id } });
      expect(await getCustomerBilling(tx, head.id)).toMatchObject({
        partnerId: master.id,
        totals: { unpaid: invoice.total },
      });
      await expect(link(shop, master.id)).rejects.toThrow("架空の本社");
      await expect(link(head, null)).rejects.toThrow("読み込み直し");
      await expect(link(await current(), buyer.id)).rejects.toThrow("選び直し");
      await link(await current(), master.id);
      const replacement = await partner("架空の変更先");
      await link(await current(), replacement.id);
      expect((await getCustomerBilling(tx, head.id))!.rows).toHaveLength(0);
      await link(await current(), null);
      expect((await current()).partnerId).toBeNull();
      expect(
        await tx.auditLog.count({ where: { entityId: head.id, action: "customer.partner" } }),
      ).toBe(4);
    }));
  it("消去済みの顧客は読み取らず、請求先も変更できない", () =>
    scenario(async ({ tx, shop, a, buyer, link }) => {
      await eraseCustomer(
        tx,
        { id: shop.id, expectedRevision: shop.revision, name: shop.name },
        owner,
      );
      const erased = await tx.customer.findUniqueOrThrow({ where: { id: shop.id } });
      expect(await getCustomerBilling(tx, shop.id)).toBeNull();
      expect(await getDealBilling(tx, a.id)).toBeNull();
      await expect(link(erased, buyer.id)).rejects.toThrow("顧客が見つかりません");
    }));
  it("明細の残りを請求書にしたときの税込額と一致し、下書きの間は減らない", () =>
    scenario(async ({ tx, a, shop, issue, draft }) => {
      const order = await saveDealOrder(
        tx,
        a.id,
        { title: "架空の受注", orderedOn: day, lines: [item] },
        owner,
      );
      const line = orderLines(order.lines)[0]!;
      const values = (quantity: string) => ({
        dealOrderId: order.id,
        lines: [{ ...item, orderLineId: line.id, quantity }],
      });
      await issue(values("4"));
      const rest = await draft(values("6"));
      expect((await getDealBilling(tx, a.id))!.totals.unbilled).toBe(rest.total);
      expect((await getCustomerBilling(tx, shop.id))!.totals.unbilled).toBe(rest.total);
      await issueInvoice(tx, rest.id, owner);
      expect((await getDealBilling(tx, a.id))!.totals.unbilled).toBe(0n);
    }));
});
