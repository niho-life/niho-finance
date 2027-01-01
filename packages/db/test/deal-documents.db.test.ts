// Requires features: customers deal-profit books invoicing expenses
import { describe, it, expect, vi } from "vitest";
import {
  attachDealTargets,
  createCustomer,
  createDeal,
  createInvoiceDraft,
  createPartner,
  createRecurringInvoice,
  createRecurringInvoiceDraft,
  createUser,
  deleteCustomer,
  deleteDeal,
  divideDealTarget,
  getTargetDeals,
  issueInvoice,
  linkCustomerPartner,
  loadDocumentDeal,
  markInvoiceSent,
  newId,
  pauseRecurringInvoice,
  postPurchaseOrderPayable,
  restoreCustomer,
  saveDealOrder,
  saveWithDeal,
  searchDealTargets,
  setCompanyFeature,
  type SaveDealInput,
  type Tx,
  type InvoiceDraftInput,
} from "../src";
import { postJournalEntriesInTransaction } from "../src/journal";
import { toDbDate } from "../src/dates";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const owner = { actor: "owner@example.com" };
const day = "2027-05-12";
const rollback = new Error("rollback");
async function setup(tx: Tx) {
  await setCompanyFeature(tx, "customers", true, owner);
  await setCompanyFeature(tx, "dealProfit", true, owner);
  const customer = await createCustomer(tx, { kind: "company", name: "架空商事" }, owner);
  const deal = await createDeal(tx, customer.id, { title: "試作" }, owner);
  const other = await createDeal(tx, customer.id, { title: "開発" }, owner);
  const buyer = await createPartner(tx, { kind: "customer", name: "架空の請求先" }, owner);
  const refs = await seededRefs(tx);
  const year = await createFiscalYear(tx, {
    no: 8612,
    startDate: "2027-04-01",
    endDate: "2028-03-31",
    tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
  });
  const draft = (price = "100", changes: Partial<InvoiceDraftInput> = {}): InvoiceDraftInput => ({
    partnerId: buyer.id,
    docType: "invoice",
    title: "架空の制作",
    issueDate: day,
    dueDate: "",
    pricesIncludeTax: false,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    sourceInvoiceId: "",
    lines: [
      {
        date: "",
        name: "制作",
        quantity: "1",
        unit: "式",
        unitPrice: price,
        taxCategoryCode: "sales_10",
      },
    ],
    ...changes,
  });
  const save = (input: InvoiceDraftInput, dealId?: string, copiedFrom?: string, options = owner) =>
    saveWithDeal(
      tx,
      (t) => createInvoiceDraft(t, input, options),
      { kind: "invoice", dealId, copiedFrom },
      options,
    );
  const target = (id: string) => getTargetDeals(tx, { kind: "invoice", id });
  const journal = (id: string) => getTargetDeals(tx, { kind: "journal", id });
  const change = (id: string, dealId: string) =>
    saveWithDeal(tx, () => Promise.resolve({ id }), { kind: "invoice", dealId }, owner);
  const recurring = (input: Omit<SaveDealInput, "kind">) =>
    saveWithDeal(
      tx,
      (t) =>
        createRecurringInvoice(
          t,
          {
            name: "架空の顧問料",
            partnerId: buyer.id,
            title: "顧問料",
            pricesIncludeTax: false,
            note: "",
            revenueAccountId: "",
            segmentId: "",
            lines: [
              {
                name: "顧問料",
                quantity: "1",
                unit: "月",
                unitPrice: "50000",
                taxCategoryCode: "sales_10",
              },
            ],
            frequency: "monthly",
            issueDay: "25",
            targetMonthOffset: "0",
            dueMonths: "1",
            dueDay: "31",
            startDate: "2027-05-01",
            endDate: "",
          },
          owner,
        ),
      { kind: "recurring", ...input },
      owner,
    );
  return {
    tx,
    customer,
    deal,
    other,
    buyer,
    refs,
    year,
    draft,
    save,
    target,
    journal,
    change,
    recurring,
  };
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
describe.skipIf(!hasTestDatabase)("書類・取引と案件", () => {
  it("新規・変更・解除を監査し、同じ値なら記録しない", () =>
    scenario(async ({ tx, deal, other, draft, save, target, change }) => {
      const { id } = await save(draft(), deal.id);
      const count = () => tx.auditLog.count({ where: { entity: "deal_link" } });
      const before = await count();
      expect(await target(id)).toMatchObject({
        basis: 100n,
        exempt: false,
        deals: [{ id: deal.id, amount: 100n, source: null }],
      });
      await change(id, deal.id);
      expect(await count()).toBe(before);
      await change(id, other.id);
      expect(await target(id)).toMatchObject({ deals: [{ id: other.id }] });
      await change(id, "");
      expect((await target(id))?.deals).toEqual([]);
      expect(await count()).toBe(before + 3);
    }));
  it("書類と印の片方が失敗したら外側の取引も戻る", async () => {
    for (const failDocument of [true, false]) {
      const db = testPrisma();
      let id = "";
      await expect(
        db.$transaction(
          async (tx) => {
            const { deal, draft } = await setup(tx);
            await saveWithDeal(
              tx,
              async (t) => {
                const record = await createInvoiceDraft(
                  t,
                  draft("100", { docType: "delivery" }),
                  owner,
                );
                id = record.id;
                if (failDocument) throw new Error("書類の失敗");
                return record;
              },
              { kind: "invoice", dealId: deal.id },
              owner,
            );
          },
          { timeout: 60000 },
        ),
      ).rejects.toThrow(failDocument ? "書類の失敗" : "付ける対象");
      expect(id).not.toBe("");
      expect(await db.invoice.count({ where: { id } })).toBe(0);
      expect(await db.dealLink.count({ where: { invoiceId: id } })).toBe(0);
    }
  });
  it("変換・上書き・複製と請求書の仕訳", () =>
    scenario(async ({ tx, deal, other, draft, save, target, journal, change }) => {
      const quote = await save(draft("100", { docType: "quote" }), deal.id);
      await issueInvoice(tx, quote.id, owner);
      const invoice = await save(draft("100", { sourceInvoiceId: quote.id }));
      const inherited = await loadDocumentDeal(tx, { kind: "invoice", id: invoice.id });
      expect(inherited.inherited?.source).toMatch(/^見積書 /);
      expect(inherited.inherited?.deals).toEqual([deal.title]);
      expect((await target(invoice.id))?.deals[0]?.source).toBe(inherited.inherited?.source);
      const copy = await save(draft("200"), undefined, invoice.id);
      expect(await target(copy.id)).toMatchObject({
        deals: [{ id: deal.id, amount: 200n, markedAmount: null }],
      });
      await change(invoice.id, other.id);
      const issued = await issueInvoice(tx, invoice.id, owner);
      expect(await journal(issued.journalEntryId!)).toMatchObject({
        via: { invoiceId: invoice.id },
        candidate: false,
        deals: [{ id: other.id }],
      });
    }));
  it("案件なしの残りを含む配分を新しい額に直し、削除済みは外す", () =>
    scenario(async ({ tx, deal, other, draft, save, target, change }) => {
      const source = await save(draft());
      for (const [id, amount] of [
        [deal.id, 30n],
        [other.id, 20n],
      ] as const)
        await attachDealTargets(tx, id, [{ kind: "invoice", id: source.id, amount }], owner);
      const { split, value } = await loadDocumentDeal(tx, { copy: source.id });
      expect([value, split?.map((d) => d.title).sort()]).toEqual([
        "",
        [deal.title, other.title].sort(),
      ]);
      await expect(change(source.id, "")).rejects.toThrow("額を分けた案件");
      const copy = await save(draft("201"), undefined, source.id);
      expect((await target(copy.id))?.deals.map((d) => d.amount)).toEqual([60n, 40n]);
      await deleteDeal(tx, { id: deal.id, expectedRevision: deal.revision }, owner);
      const again = await save(draft("200"), undefined, source.id);
      expect(await target(again.id)).toMatchObject({ deals: [{ id: other.id, amount: 40n }] });
    }));
  it("経理の複製では引き継ぎだけ許し、機能が切なら印を付けない", () =>
    scenario(async ({ tx, deal, draft, save, target }) => {
      const source = await save(draft(), deal.id);
      const actor = newId() + "@example.invalid";
      await createUser(tx, { email: actor, role: "accountant", customerAccess: false }, owner);
      const copy = await save(draft(), undefined, source.id, { actor });
      expect(await target(copy.id)).toMatchObject({ deals: [{ id: deal.id }] });
      expect(await tx.auditLog.count({ where: { actor, action: "deal_link.create" } })).toBe(1);
      await expect(save(draft(), deal.id, undefined, { actor })).rejects.toThrow("権限");
      await setCompanyFeature(tx, "dealProfit", false, owner);
      const off = await save(draft(), undefined, source.id, { actor });
      expect(await tx.dealLink.count({ where: { invoiceId: off.id } })).toBe(0);
    }));
  it("定期請求から毎月引き継ぎ、停止中でも付け替えられる", () =>
    scenario(async ({ tx, deal, other, target, recurring }) => {
      const { id } = await recurring({ dealId: deal.id });
      for (const month of ["2027-05", "2027-06"]) {
        const { invoice } = await createRecurringInvoiceDraft(
          tx,
          { recurringInvoiceId: id, month },
          { ...owner, today: "2027-06-26" },
        );
        expect(await target(invoice.id)).toMatchObject({
          deals: [{ id: deal.id, amount: 50000n, source: "定期請求 架空の顧問料" }],
          needsReview: false,
        });
      }
      await pauseRecurringInvoice(tx, id, owner);
      await saveWithDeal(
        tx,
        () => Promise.resolve({ id }),
        { kind: "recurring", dealId: other.id },
        owner,
      );
      expect(await getTargetDeals(tx, { kind: "recurring", id })).toMatchObject({
        deals: [{ id: other.id }],
        needsReview: false,
      });
    }));
  it("請求書から作る定期請求は、案件が 1 つのときだけ引き継ぐ", () =>
    scenario(async ({ tx, deal, other, draft, save, recurring }) => {
      const deals = async (copiedFrom: string) => {
        const { id } = await recurring({ copiedFrom });
        return (await getTargetDeals(tx, { kind: "recurring", id }))?.deals.map((d) => d.id);
      };
      const single = await save(draft(), deal.id);
      expect(await deals(single.id)).toEqual([deal.id]);
      const divided = await save(draft());
      for (const { id } of [deal, other])
        await attachDealTargets(tx, id, [{ kind: "invoice", id: divided.id, amount: 50n }], owner);
      expect(await deals(divided.id)).toEqual([]);
    }));
  it("発注書は下書きのまま付けて分けられ、原価の候補には送付後に出る", () =>
    scenario(async ({ tx, deal, other, draft, save, target }) => {
      const vendor = await createPartner(tx, { name: "架空の仕入先", kind: "vendor" }, owner);
      const order = await save(
        draft("100", {
          docType: "purchase_order",
          partnerId: vendor.id,
          deliveryDeadline: "2027-05-20",
          deliveryPlace: "架空の倉庫",
          dueDate: "2027-05-31",
          paymentMethod: "cash",
        }),
      );
      const found = async () =>
        (await searchDealTargets(tx, deal.id, { side: "cost", q: "架空の制作" })).rows.some(
          (row) => row.id === order.id,
        );
      expect([(await target(order.id))?.candidate, await found()]).toEqual([true, false]);
      const [link] = await attachDealTargets(
        tx,
        deal.id,
        [{ kind: "invoice", id: order.id }],
        owner,
      );
      await divideDealTarget(
        tx,
        deal.id,
        { id: link!.id, amount: "60", otherDealId: other.id, otherAmount: "40" },
        owner,
      );
      expect((await target(order.id))?.deals.map((d) => d.amount).sort()).toEqual([40n, 60n]);
    }));
  it("取引先の一意性・統合・無効・削除と復元", () =>
    scenario(async ({ tx, customer, deal, buyer }) => {
      const link = (id: string) => linkCustomerPartner(tx, deal.id, id, owner);
      await link(buyer.id);
      await link(buyer.id);
      expect(
        await tx.auditLog.count({ where: { entityId: customer.id, action: "customer.partner" } }),
      ).toBe(1);
      const second = await createCustomer(tx, { kind: "company", name: "架空の別会社" }, owner);
      const other = await createDeal(tx, second.id, { title: "別件" }, owner);
      const master = await createPartner(tx, { name: "架空の統合先", kind: "customer" }, owner);
      await tx.partner.update({
        where: { id: buyer.id },
        data: { isActive: false, mergedIntoId: master.id },
      });
      expect(await loadDocumentDeal(tx, { dealId: deal.id })).toMatchObject({
        partnerId: master.id,
      });
      await expect(link(buyer.id)).rejects.toThrow("選び直し");
      await expect(linkCustomerPartner(tx, other.id, master.id, owner)).rejects.toThrow(
        "顧客「架空商事」",
      );
      const inactive = await createPartner(tx, { name: "架空の無効先", kind: "customer" }, owner);
      await tx.partner.update({ where: { id: inactive.id }, data: { isActive: false } });
      await expect(link(inactive.id)).rejects.toThrow("選び直し");
      const row = await tx.customer.findUniqueOrThrow({ where: { id: customer.id } });
      const deleted = await deleteCustomer(
        tx,
        { id: row.id, expectedRevision: row.revision },
        owner,
      );
      expect(deleted.partnerId).toBeNull();
      const audit = await tx.auditLog.findFirstOrThrow({
        where: { entityId: row.id, action: "customer.delete" },
      });
      expect(audit.before).toMatchObject({ partnerId: buyer.id });
      expect(audit.after).toMatchObject({ partnerId: null });
      const restored = await restoreCustomer(
        tx,
        { id: row.id, expectedRevision: deleted.revision },
        owner,
      );
      expect(restored.partnerId).toBeNull();
    }));
  it("同じ顧客の別の案件を保存している間も、取引先とつなげられる", async () => {
    const db = testPrisma();
    const company = await db.company.findFirstOrThrow();
    await setCompanyFeature(db, "customers", true, owner);
    await setCompanyFeature(db, "dealProfit", true, owner);
    const customer = await createCustomer(db, { kind: "company", name: "架空の同時保存" }, owner);
    const [first, second] = [
      await createDeal(db, customer.id, { title: "一つ目" }, owner),
      await createDeal(db, customer.id, { title: "二つ目" }, owner),
    ];
    const partner = await createPartner(db, { kind: "customer", name: "架空の同時保存" }, owner);
    try {
      let linking: Promise<unknown> = Promise.resolve();
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM customer WHERE id = ${customer.id} FOR SHARE`;
        linking = linkCustomerPartner(db, first.id, partner.id, owner);
        linking.catch(() => {});
        await vi.waitFor(
          async () => {
            const [row] = await db.$queryRaw<[{ blocked: bigint }]>`
              SELECT count(*) AS blocked FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(row.blocked).toBeGreaterThan(0n);
          },
          { timeout: 4000 },
        );
        await saveDealOrder(tx, second.id, { title: "受注", orderedOn: day, amount: "100" }, owner);
      });
      await linking;
      expect(await db.customer.findUnique({ where: { id: customer.id } })).toMatchObject({
        partnerId: partner.id,
      });
    } finally {
      // 案件の履歴は消せないので、論理削除で片付ける。
      const user = await db.user.findUniqueOrThrow({ where: { email: owner.actor } });
      const deleted = { deletedAt: new Date(), deletedById: user.id };
      await db.dealOrder.deleteMany({ where: { dealId: second.id } });
      await db.deal.updateMany({ where: { customerId: customer.id }, data: deleted });
      await db.customer.update({
        where: { id: customer.id },
        data: { ...deleted, partnerId: null },
      });
      await db.partner.delete({ where: { id: partner.id } });
      await db.company.update({
        where: { id: company.id },
        data: {
          customersEnabled: company.customersEnabled,
          dealProfitEnabled: company.dealProfitEnabled,
        },
      });
    }
  });
  it("締めた取引の分割と給与の除外", () =>
    scenario(async ({ tx, year, refs, deal, other, journal }) => {
      const lines = [
        {
          side: "debit" as const,
          accountId: refs.account("1360"),
          amount: 100n,
          taxAmount: 0n,
          taxCategoryCode: "na",
          segmentId: refs.segment("corporate"),
        },
        {
          side: "credit" as const,
          accountId: refs.account("4040"),
          amount: 100n,
          taxAmount: 0n,
          taxCategoryCode: "na",
          segmentId: refs.segment("contract"),
        },
      ];
      const [entry, payroll] = await postJournalEntriesInTransaction(
        tx,
        year,
        [
          {
            entryDate: day,
            description: "架空の売上",
            kind: "normal",
            sourceKind: "manual",
            lines,
          },
          {
            entryDate: day,
            description: "架空の除外",
            kind: "normal",
            sourceKind: "payroll",
            sourceId: newId(),
            lines,
          },
        ],
        owner.actor,
      );
      expect(await journal(payroll!.id)).toBeNull();
      expect(await journal(entry!.id)).toMatchObject({ candidate: true, deals: [] });
      await tx.fiscalYear.update({
        where: { id: year.id },
        data: { lockedThrough: toDbDate("2027-05-31") },
      });
      for (const d of [deal, other])
        await attachDealTargets(tx, d.id, [{ kind: "journal", id: entry!.id, amount: 50n }], owner);
      expect(await journal(entry!.id)).toMatchObject({
        deals: [{ amount: 50n }, { amount: 50n }],
        needsReview: false,
      });
    }));
  it("発注書の支払は発注書側で操作する", () =>
    scenario(async ({ tx, deal, refs, draft, journal, save }) => {
      const vendor = await createPartner(tx, { name: "架空の仕入先", kind: "vendor" }, owner);
      const order = await save(
        draft("1000000", {
          docType: "purchase_order",
          partnerId: vendor.id,
          deliveryDeadline: "2027-05-20",
          deliveryPlace: "架空の倉庫",
          dueDate: "2027-05-31",
          paymentMethod: "cash",
        }),
        deal.id,
      );
      await issueInvoice(tx, order.id, owner);
      await markInvoiceSent(tx, order.id, { sentTo: "郵送" }, owner);
      const id = await postPurchaseOrderPayable(
        tx,
        order.id,
        newId(),
        {
          type: "expense",
          timing: "later",
          counterpart: "",
          entryDate: day,
          dueDate: "2027-05-31",
          description: "架空の資材",
          amount: "110000",
          partnerId: vendor.id,
          accountId: refs.account("5100"),
          taxCategoryCode: "purchase_10",
          segmentId: refs.segment("contract"),
        },
        owner,
      );
      const trade = await tx.manualOpenTrade.findUniqueOrThrow({ where: { id } });
      expect(await journal(trade.journalEntryId!)).toMatchObject({
        via: { invoiceId: order.id },
        candidate: false,
        deals: [{ id: deal.id }],
      });
    }));
});
