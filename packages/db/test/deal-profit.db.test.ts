// Requires features: customers deal-profit books invoicing expenses
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  attachDealTargets,
  detachDealTarget,
  divideDealTarget,
  saveDealItem,
  saveDealOrder,
  deleteDealRecord,
  createConsolidatedInvoice,
  orderLines,
  orderInput,
  updateInvoiceDraft,
  saveDealPlan,
  saveDealEdit,
  getDealProfit,
  listDealProfit,
  createDeal,
  createCustomer,
  deleteDeal,
  restoreDeal,
  deleteCustomer,
  restoreCustomer,
  createUser,
  featureBackupDenial,
  setCompanyFeature,
  countOpenFeatureWork,
  newId,
  createPartner,
  createWallet,
  registerWalletTransaction,
  reopenWalletTransaction,
  attachExpenseSchedule,
  postMonthlyExpenses,
  postAccrual,
  postVoucherEntry,
  correctJournalEntry,
  createInvoiceDraft,
  issueInvoice,
  orderInvoiceLines,
  loadInvoiceDraftInput,
  voidInvoice,
  createQuoteRevisionDraft,
  createRecurringInvoice,
  createRecurringInvoiceDraft,
  markInvoiceSent,
  postPurchaseOrderPayable,
  registerPayable,
  cancelPayable,
  cancelManualOpenTrade,
  searchDealTargets,
  registerDocument,
  exportBackupSnapshot,
  type BackupSnapshot,
  type InvoiceDraftInput,
} from "../src";
import { postJournalEntriesInTransaction } from "../src/journal";
import { readSnapshotTables, backupTableSpecs } from "../src/backup";
import { readProfitSources, calculateProfit } from "../src/deal-profit";
import { entryAmounts } from "../src/deal-profit-math";
import { toDbDate } from "../src/dates";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs, createFiscalYear } from "./support/refs";

const owner = { actor: "owner@example.com" };
const day = "2027-05-12" as const;
const revision = (row: { id: string; revision: number }) => ({
  id: row.id,
  expectedRevision: row.revision,
});
const rollback = new Error("rollback");
async function setup(tx: Tx) {
  await setCompanyFeature(tx, "customers", true, owner);
  await setCompanyFeature(tx, "dealProfit", true, owner);
  const customer = await createCustomer(tx, { kind: "company", name: "架空商事" }, owner);
  const deal = await createDeal(tx, customer.id, { title: "試作" }, owner);
  const other = await createDeal(tx, customer.id, { title: "開発" }, owner);
  const refs = await seededRefs(tx);
  const year = await createFiscalYear(tx, {
    no: 8612,
    startDate: "2027-04-01",
    endDate: "2028-03-31",
    tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
  });
  const vendor = await createPartner(tx, { name: "架空の仕入先", kind: "vendor" }, owner);
  const buyer = await createPartner(tx, { name: "架空の請求先", kind: "customer" }, owner);
  const wallet = await createWallet(tx, { name: "架空の預金口座", kind: "bank" }, owner);
  const attach = (
    id: string,
    kind: "journal" | "invoice" | "recurring" = "journal",
    amount?: bigint,
    purchaseOrderId?: string,
  ) => attachDealTargets(tx, deal.id, [{ kind, id, amount, purchaseOrderId }], owner);
  const detail = async () => (await getDealProfit(tx, deal.id))!;
  const voucher = (amount: string) => ({
    entryDate: day,
    kind: "normal" as const,
    description: "架空の売上",
    lines: [
      {
        side: "debit" as const,
        accountId: refs.account("1360"),
        amount,
        taxCategoryCode: "na",
        segmentId: refs.segment("corporate"),
      },
      {
        side: "credit" as const,
        accountId: refs.account("4040"),
        amount,
        taxCategoryCode: "na",
        segmentId: refs.segment("contract"),
      },
    ],
  });
  const draft = (changes: Partial<InvoiceDraftInput> = {}): InvoiceDraftInput => ({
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
        unitPrice: "1000000",
        taxCategoryCode: "sales_10",
      },
    ],
    ...changes,
  });
  const issue = async (input: InvoiceDraftInput) =>
    issueInvoice(tx, (await createInvoiceDraft(tx, input, owner)).id, owner);
  const receive = async () => {
    const { document } = await registerDocument(
      tx,
      {
        storageKey: "documents/2027/05/" + newId() + ".pdf",
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 100,
        originalName: "架空の請求書.pdf",
        source: "upload",
      },
      owner,
    );
    const post = () =>
      registerPayable(
        tx,
        {
          documentId: document.id,
          partnerId: vendor.id,
          invoiceDate: day,
          dueDate: "",
          amount: "550000",
          accountId: refs.account("5100"),
          taxCategoryCode: "purchase_10_ni",
          segmentId: "",
          description: "",
          walletId: "",
        },
        owner,
      );
    return { document, post };
  };
  return {
    tx,
    customer,
    deal,
    other,
    refs,
    year,
    vendor,
    buyer,
    wallet,
    attach,
    detail,
    voucher,
    draft,
    issue,
    receive,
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
describe.skipIf(!hasTestDatabase)("受注・粗利", () => {
  const item = {
    kind: "amount" as const,
    name: "架空の部品",
    unit: "個",
    quantity: "10",
    unitPrice: "100",
    taxCategoryCode: "sales_10",
  };
  const fields = { title: "架空の受注", orderedOn: day, lines: [item] };
  it("受注を分けて納品・請求し、超過と書類にある明細の変更を拒む", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      const order = await saveDealOrder(tx, deal.id, fields, owner);
      const id = orderLines(order.lines)[0]!.id;
      const values = (quantity: string) =>
        draft({ dealOrderId: order.id, lines: [{ ...item, orderLineId: id, quantity }] });
      const first = await issue({ ...values("4"), docType: "delivery" });
      await issue({ ...values("6"), docType: "delivery" });
      await expect(
        createInvoiceDraft(tx, { ...values("1"), docType: "delivery" }, owner),
      ).rejects.toThrow("残りは 0");
      const converted = await issue({
        ...values("4"),
        dealOrderId: undefined,
        sourceInvoiceId: first.id,
      });
      expect(
        (await tx.invoice.findUniqueOrThrow({ where: { id: converted.id } })).dealOrderId,
      ).toBe(order.id);
      const second = await createInvoiceDraft(tx, values("6"), owner);
      await expect(updateInvoiceDraft(tx, second.id, values("7"), owner)).rejects.toThrow(
        "残りは 6",
      );
      await issueInvoice(tx, second.id, owner);
      expect((await orderInput(tx, order.id, "invoice"))?.lines).toEqual([]);
      for (const change of [
        { quantity: "9" },
        { name: "変更" },
        { unit: "式" },
        { unitPrice: "120" },
        { taxCategoryCode: "sales_8r" },
      ])
        await expect(
          saveDealOrder(
            tx,
            deal.id,
            { ...fields, ...revision(order), lines: [{ ...item, id, ...change }] },
            owner,
          ),
        ).rejects.toThrow();
      await expect(
        saveDealOrder(
          tx,
          deal.id,
          { ...fields, ...revision(order), pricesIncludeTax: true, lines: [{ ...item, id }] },
          owner,
        ),
      ).rejects.toThrow();
      await expect(
        deleteDealRecord(tx, deal.id, { kind: "order", ...revision(order) }, owner),
      ).rejects.toThrow();
      await voidInvoice(tx, second.id, { reason: "取消" }, owner);
      expect((await orderInput(tx, order.id, "invoice"))?.lines[0]?.quantity).toBe("6");
      await setCompanyFeature(tx, "dealProfit", false, owner);
      await expect(createInvoiceDraft(tx, values("7"), owner)).rejects.toThrow("残りは 6");
      expect(
        JSON.stringify(await tx.auditLog.findMany({ where: { entityId: order.id } })),
      ).not.toContain(item.name);
    }));
  it("一部の品目だけ納品したら、請求書には納品した数量を入れ、残りのある行も返す", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      const order = await saveDealOrder(
        tx,
        deal.id,
        { ...fields, lines: [item, { ...item, name: "架空の設定" }] },
        owner,
      );
      const [first] = orderLines(order.lines);
      await issue(
        draft({
          docType: "delivery",
          dealOrderId: order.id,
          lines: [{ ...item, orderLineId: first!.id, quantity: "4" }],
        }),
      );
      const quantities = async (type: "invoice" | "delivery") =>
        (await orderInput(tx, order.id, type))?.lines.map((l) => l.quantity);
      expect(await quantities("invoice")).toEqual(["4", "0"]);
      expect(await quantities("delivery")).toEqual(["6", "10"]);
    }));
  it("合算と直接の請求を合わせて数える", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      const order = await saveDealOrder(tx, deal.id, fields, owner);
      const values = (quantity: string) =>
        draft({
          dealOrderId: order.id,
          lines: [{ ...item, orderLineId: orderLines(order.lines)[0]!.id, quantity }],
        });
      const a = await issue({ ...values("4"), docType: "delivery" });
      const b = await issue({ ...values("6"), docType: "delivery" });
      await issue(values("4"));
      const combined = await createConsolidatedInvoice(tx, [a.id, b.id], { ...owner, today: day });
      expect(combined.draft.total).toBe(660n);
      await expect(createInvoiceDraft(tx, values("1"), owner)).rejects.toThrow("残りは 0");
    }));
  it("一部を請求した受注の納品書と、受注の無い納品書を合算し、残りの額を食い違わせない", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      const order = await saveDealOrder(tx, deal.id, fields, owner);
      const line = { ...item, orderLineId: orderLines(order.lines)[0]!.id };
      const values = (quantity: string) =>
        draft({ dealOrderId: order.id, lines: [{ ...line, quantity }] });
      const linked = await issue({ ...values("10"), docType: "delivery" });
      const plain = await issue(
        draft({ docType: "delivery", lines: [{ ...item, quantity: "5", unitPrice: "133" }] }),
      );
      await issue({ ...values("4"), sourceInvoiceId: linked.id });
      const { draft: combined, difference } = await createConsolidatedInvoice(
        tx,
        [linked.id, plain.id],
        { ...owner, today: day },
      );
      // 6 × 100 と 5 × 133 の税込: 660 + 731、合わせると 1,391（端数処理は 1 回）
      expect(combined.total).toBe(1391n);
      expect(difference).toBe(0n);
      expect(
        await tx.invoiceSource.findMany({
          where: { invoiceId: combined.id },
          orderBy: { position: "asc" },
          select: { basisAmount: true },
        }),
      ).toEqual([{ basisAmount: 660n }, { basisAmount: 731n }]);
      await issueInvoice(tx, combined.id, owner);
      // どちらも、もう請求できない
      await expect(createInvoiceDraft(tx, values("1"), owner)).rejects.toThrow("残りは 0");
      await expect(
        createInvoiceDraft(
          tx,
          draft({ sourceInvoiceId: plain.id, lines: [{ ...item, quantity: "1" }] }),
          owner,
        ),
      ).rejects.toThrow("残りの額を超えています");
      await expect(
        createConsolidatedInvoice(tx, [linked.id, plain.id], { ...owner, today: day }),
      ).rejects.toThrow("上限までの請求書");
    }));
  it("納品書から作る請求書は請求の残りを使い、受注に無い行は 1 回だけ引き継ぐ", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      const order = await saveDealOrder(tx, deal.id, fields, owner);
      const line = { ...item, orderLineId: orderLines(order.lines)[0]!.id };
      const postage = { ...item, name: "架空の送料", quantity: "1", unitPrice: "300" };
      const delivery = await issue(
        draft({ docType: "delivery", dealOrderId: order.id, lines: [line, postage] }),
      );
      const plain = await issue(
        draft({ docType: "delivery", lines: [{ ...item, quantity: "5", unitPrice: "133" }] }),
      );
      const input = async () => {
        const source = await loadInvoiceDraftInput(tx, delivery.id);
        const { lines, quantities } = await orderInvoiceLines(tx, source!);
        return [lines.map((l) => l.name + l.quantity), quantities.map((q) => q.remaining)];
      };
      expect(await input()).toEqual([[item.name + "10", postage.name + "1"], ["10"]]);
      // 受注に無い行の分は、合算した相手の書類の残りの額に数えない: 1,300 + 665 の税込
      const combined = await createConsolidatedInvoice(tx, [delivery.id, plain.id], {
        ...owner,
        today: day,
      });
      expect(combined.draft.total).toBe(2161n);
      await issueInvoice(tx, combined.draft.id, owner);
      await expect(
        createInvoiceDraft(
          tx,
          draft({ sourceInvoiceId: plain.id, lines: [{ ...item, quantity: "1" }] }),
          owner,
        ),
      ).rejects.toThrow("残りの額を超えています");
      await voidInvoice(tx, combined.draft.id, { reason: "取消" }, owner);
      await issue(
        draft({ sourceInvoiceId: delivery.id, lines: [{ ...line, quantity: "4" }, postage] }),
      );
      expect(await input()).toEqual([[item.name + "6"], ["6"]]);
    }));
  it("端数の切り上げでも、納品書を分けて全部の数量を請求できる", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      await tx.company.updateMany({ data: { invoiceRounding: "up" } });
      const odd = { ...item, unitPrice: "33" };
      const order = await saveDealOrder(tx, deal.id, { ...fields, lines: [odd] }, owner);
      const line = { ...odd, orderLineId: orderLines(order.lines)[0]!.id };
      const delivery = await issue(
        draft({ docType: "delivery", dealOrderId: order.id, lines: [line] }),
      );
      for (const quantity of ["3", "3", "4"])
        await issue(draft({ sourceInvoiceId: delivery.id, lines: [{ ...line, quantity }] }));
      expect((await orderInput(tx, order.id, "invoice"))?.lines).toEqual([]);
    }));
  it("明細を送らない更新は、額の変更を断り、納期と明細を保つ", () =>
    scenario(async ({ tx, deal }) => {
      const order = await saveDealOrder(tx, deal.id, { ...fields, dueOn: day }, owner);
      const { lines: _lines, ...rest } = fields;
      const save = (change: object) =>
        saveDealOrder(tx, deal.id, { ...rest, ...revision(order), ...change }, owner);
      await expect(save({ amount: 999 })).rejects.toThrow("明細で変更");
      expect(await save({ amount: 1000 })).toMatchObject({
        revision: order.revision,
        dueOn: order.dueOn,
        lines: order.lines,
      });
      expect(await save({ dueOn: "" })).toMatchObject({
        dueOn: null,
        lines: order.lines,
        amount: 1000n,
      });
    }));
  it("受注になった見積書からの変換を拒む", () =>
    scenario(async ({ tx, deal, draft, issue }) => {
      const quote = await issue(draft({ docType: "quote" }));
      await saveDealOrder(tx, deal.id, { ...fields, quoteId: quote.id }, owner);
      for (const docType of ["delivery", "invoice"] as const)
        await expect(
          createInvoiceDraft(tx, draft({ docType, sourceInvoiceId: quote.id }), owner),
        ).rejects.toThrow("受注から作ってください");
    }));
  it("同時に残りを取る下書きは一方だけ保存する", async () => {
    const db = testPrisma();
    const company = await db.company.findFirstOrThrow();
    await setCompanyFeature(db, "customers", true, owner);
    await setCompanyFeature(db, "dealProfit", true, owner);
    const customer = await createCustomer(db, { kind: "company", name: "架空の同時受注" }, owner);
    try {
      const deal = await createDeal(db, customer.id, { title: "試作" }, owner);
      const buyer = await createPartner(db, { name: "架空の同時請求先", kind: "customer" }, owner);
      const order = await saveDealOrder(db, deal.id, fields, owner);
      const input: InvoiceDraftInput = {
        docType: "delivery",
        partnerId: buyer.id,
        issueDate: day,
        dealOrderId: order.id,
        lines: [{ ...item, orderLineId: orderLines(order.lines)[0]!.id, quantity: "6" }],
        title: "試作",
        dueDate: "",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
      };
      const results = await Promise.allSettled([
        createInvoiceDraft(db, input, owner),
        createInvoiceDraft(db, input, owner),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const failure = results.find((r) => r.status === "rejected");
      expect(failure?.reason).toBeInstanceOf(Error);
      expect(String(failure?.reason)).toContain("残りは 4");
    } finally {
      await deleteCustomer(db, revision(customer), owner);
      await setCompanyFeature(db, "dealProfit", company.dealProfitEnabled, owner);
      await setCompanyFeature(db, "customers", company.customersEnabled, owner);
    }
  });
  it("案件と予定の片方が古いと両方を保存しない", async () => {
    const db = testPrisma();
    const company = await db.company.findFirstOrThrow();
    await setCompanyFeature(db, "customers", true, owner);
    await setCompanyFeature(db, "dealProfit", true, owner);
    const customer = await createCustomer(db, { kind: "company", name: "架空の同時編集" }, owner);
    try {
      const deal = await createDeal(db, customer.id, { title: "試作" }, owner);
      await saveDealPlan(db, deal.id, { plannedCost: "50" }, owner);
      const before = await getDealProfit(db, deal.id);
      const fields = {
        title: "変更",
        amount: "100",
        plannedCost: "80",
        dealRevision: String(deal.revision),
        expectedRevision: String(before!.deal.planRevision),
      };
      for (const stale of [
        { dealRevision: String(deal.revision + 1) },
        { expectedRevision: "0" },
      ]) {
        await expect(saveDealEdit(db, deal.id, { ...fields, ...stale }, owner)).rejects.toThrow(
          "画面を読み込み直してください",
        );
        const current = await getDealProfit(db, deal.id);
        expect(current?.deal).toEqual(before?.deal);
      }
      await saveDealEdit(db, deal.id, fields, owner);
      expect((await getDealProfit(db, deal.id))?.deal).toMatchObject({
        title: "変更",
        plannedCost: 80n,
      });
    } finally {
      await deleteCustomer(db, revision(customer), owner);
      await setCompanyFeature(db, "dealProfit", company.dealProfitEnabled, owner);
      await setCompanyFeature(db, "customers", company.customersEnabled, owner);
    }
  });
  it("候補は50件まで。付いた物・給与・請求書を除き、ひと続きはまとめる", () =>
    scenario(async ({ tx, deal, year, refs, attach }) => {
      const input = {
        entryDate: day,
        kind: "normal" as const,
        description: "架空の候補",
        sourceKind: "manual" as const,
        lines: [
          {
            side: "debit" as const,
            accountId: refs.account("1360"),
            amount: 100n,
            taxAmount: 0n,
            taxCategoryCode: "na",
          },
          {
            side: "credit" as const,
            accountId: refs.account("4040"),
            amount: 100n,
            taxAmount: 0n,
            taxCategoryCode: "na",
            segmentId: refs.segment("contract"),
          },
        ],
      };
      const sourceId = newId();
      const entries = await postJournalEntriesInTransaction(
        tx,
        year,
        [
          ...Array.from({ length: 201 }, () => input),
          { ...input, sourceKind: "payroll", description: "架空の除外", sourceId: newId() },
          { ...input, sourceKind: "invoice", description: "架空の除外", sourceId: newId() },
          { ...input, sourceKind: "wallet_txn", description: "架空の明細", sourceId },
          { ...input, sourceKind: "wallet_txn", description: "架空の明細", sourceId },
        ],
        owner.actor,
      );
      await attach(entries[0]!.id);
      const loaded = (await readProfitSources(tx)).entries.map((e) => e.id);
      expect(entries.slice(1, 201).some((e) => loaded.includes(e.id))).toBe(false);
      const search = (q: string) =>
        searchDealTargets(tx, deal.id, { side: "sales", q, from: day, to: day });
      const page = await search("架空の候補");
      expect(page.rows).toHaveLength(50);
      expect(page.more).toBe(true);
      expect((await search("架空の除外")).rows).toEqual([]);
      expect((await search("架空の明細")).rows).toMatchObject([{ basis: 200n }]);
      await attach(entries[203]!.id);
      expect((await search("架空の明細")).rows).toEqual([]);
      expect((await search(String(entries[0]!.no))).rows).toEqual([]);
    }));
  it("免税の期は税込で分け、月末の取引も含める", () =>
    scenario(async ({ tx, deal, year, attach, detail, issue, draft }) => {
      await tx.fiscalYear.update({
        where: { id: year.id },
        data: { accountingMethod: "tax_inclusive", consumptionTax: "exempt" },
      });
      const invoice = await issue(draft({ issueDate: "2027-05-31" }));
      const [mark] = await attach(invoice.id, "invoice", 1050000n);
      expect(mark?.basisAmount).toBe(1100000n);
      expect((await detail()).rows[0]).toMatchObject({ needsReview: false, exempt: true });
      const list = await listDealProfit(tx, { status: "all", from: "2027-05", to: "2027-05" });
      expect(list.deals.find((d) => d.id === deal.id)?.sales).toBe(1050000n);
    }));
  it("訂正をまたいで分け直し、締めた取引の行を変えず、二重・超過を拒む", () =>
    scenario(async ({ tx, deal, other, year, attach, voucher, detail }) => {
      const entry = await postVoucherEntry(tx, voucher("100"), owner);
      const [link] = await attach(entry.id, "journal", 40n);
      const corrected = await correctJournalEntry(
        tx,
        entry.id,
        { reason: "金額の訂正", replacement: voucher("150") },
        owner,
      );
      expect((await detail()).deal.sales).toBe(60n);
      expect((await detail()).rows[0]!.needsReview).toBe(true);
      await expect(attach(corrected.replacement.id, "journal", 10n)).rejects.toThrow("すでに");
      await expect(
        attachDealTargets(tx, other.id, [{ kind: "journal", id: entry.id, amount: 120n }], owner),
      ).rejects.toThrow("超え");
      await tx.fiscalYear.update({
        where: { id: year.id },
        data: { lockedThrough: toDbDate("2027-05-31") },
      });
      const lines = () =>
        tx.journalLine.findMany({
          where: { journalEntry: { fiscalYearId: year.id } },
          orderBy: { id: "asc" },
        });
      const before = await lines();
      await divideDealTarget(
        tx,
        deal.id,
        { id: link!.id, amount: 70n, otherDealId: other.id, otherAmount: 80n },
        owner,
      );
      expect((await detail()).deal.sales).toBe(70n);
      expect((await detail()).rows[0]!.needsReview).toBe(false);
      expect(await lines()).toEqual(before);
      const list = await listDealProfit(tx, { status: "all", from: "2027-05", to: "2027-05" });
      const revenue = await tx.journalEntry.findMany({
        where: {
          id: { in: (await readProfitSources(tx)).targets.get(entry.id)!.entries.map((e) => e.id) },
        },
        include: { lines: { include: { account: true } }, fiscalYear: true },
      });
      expect(
        list.deals
          .filter((d) => d.id === deal.id || d.id === other.id)
          .reduce((n, d) => n + d.sales, 0n),
      ).toBe(revenue.reduce((n, e) => n + entryAmounts(e.fiscalYear, e.lines).netSales, 0n));
    }));
  it("明細の戻しと再登録、期間按分の計上を元の印で集計する", () =>
    scenario(async ({ tx, wallet, refs, attach, detail, deal }) => {
      await createFiscalYear(tx, {
        no: 8614,
        startDate: "2022-04-01",
        endDate: "2023-03-31",
        tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
      });
      const line = await tx.walletTransaction.create({
        data: {
          id: newId(),
          walletId: wallet.id,
          txnDate: toDbDate("2022-05-12"),
          amount: -13200n,
          descriptionRaw: "年間利用料",
          externalId: newId(),
        },
      });
      const post = () =>
        registerWalletTransaction(
          tx,
          line.id,
          {
            description: "利用料",
            partnerId: "",
            lines: [
              {
                accountId: refs.account("5320"),
                amount: "",
                taxCategoryCode: "purchase_10",
                segmentId: refs.segment("corporate"),
                partnerId: "",
                description: "",
              },
            ],
          },
          owner,
        );
      const first = await post();
      const [mark] = await attach(first.entry.id);
      await reopenWalletTransaction(tx, line.id, { reason: "再確認" }, owner);
      expect((await detail()).rows[0]!.status).toBe("取消済み");
      const next = await post();
      expect((await detail()).deal.cost).toBe(12000n);
      await attachExpenseSchedule(
        tx,
        next.entry.id,
        { lineNo: 1, schedule: { startMonth: "2022-05", months: 12 } },
        owner,
      );
      await postMonthlyExpenses(tx, "2022-05", owner);
      expect((await detail()).deal.cost).toBe(1000n);
      // 毎月の計上から付けても、ほかの月と元の支払までひと続きになる。
      await detachDealTarget(tx, deal.id, mark!.id, owner);
      const may = await tx.expenseSchedulePosting.findFirstOrThrow({
        where: { journalEntry: { entryDate: { lte: toDbDate("2022-05-31") } } },
      });
      await postMonthlyExpenses(tx, "2022-06", owner);
      await attach(may.journalEntryId);
      expect((await detail()).deal.cost).toBe(2000n);
      await expect(attach(next.entry.id)).rejects.toThrow("すでに");
    }));
  it("付いた取引と同じ書類の、まだ付いていない計上を候補に残す", () =>
    scenario(async ({ tx, deal, refs, attach, receive }) => {
      const { document, post } = await receive();
      const payable = await post();
      const line = (side: "debit" | "credit", code: string) => ({
        side,
        accountId: refs.account(code),
        amount: "300",
        taxCategoryCode: "na",
        segmentId: refs.segment("corporate"),
      });
      const fee = await postVoucherEntry(
        tx,
        {
          entryDate: day,
          kind: "normal",
          description: "架空の手数料",
          lines: [line("debit", "5320"), line("credit", "1360")],
        },
        owner,
      );
      await tx.documentLink.create({
        data: {
          id: newId(),
          documentId: document.id,
          journalEntryId: fee.id,
          createdBy: owner.actor,
        },
      });
      await attach(fee.id);
      const found = await searchDealTargets(tx, deal.id, { side: "cost", from: day, to: day });
      expect(found.rows.map((r) => r.id)).toContain(payable.entry.id);
      expect(found.rows.map((r) => r.id)).not.toContain(fee.id);
    }));
  it("未払の翌期首の振り戻しはそれぞれの日付で数える", () =>
    scenario(async ({ tx, year, refs, attach, deal, detail }) => {
      await createFiscalYear(tx, { no: 8613, startDate: "2028-04-01", endDate: "2029-03-31" });
      await tx.fiscalYear.update({ where: { id: year.id }, data: { status: "closing" } });
      const posted = await postAccrual(
        tx,
        year.id,
        {
          type: "accrued_expense",
          plAccountId: refs.account("5320"),
          amount: "5000",
          segmentId: refs.segment("contract"),
          description: "架空の通信料",
          reverse: true,
        },
        owner,
      );
      await attach(posted.reversal!.id);
      expect((await detail()).deal.cost).toBe(0n);
      const period = await listDealProfit(tx, { status: "all", from: "2028-03", to: "2028-03" });
      expect(period.deals.find((d) => d.id === deal.id)?.cost).toBe(5000n);
    }));
  it("受領請求書の取消と再登録、発注書の支払と受領分を税込で差し引く", () =>
    scenario(async ({ tx, vendor, refs, attach, detail, receive, issue, draft, deal, other }) => {
      const order = await issue(
        draft({
          docType: "purchase_order",
          partnerId: vendor.id,
          deliveryDeadline: "2027-05-20",
          deliveryPlace: "架空の倉庫",
          dueDate: "2027-05-31",
          paymentMethod: "cash",
        }),
      );
      await markInvoiceSent(tx, order.id, { sentTo: "郵送" }, owner);
      await attach(order.id, "invoice");
      const { document, post } = await receive();
      const first = await post();
      const [received] = await attach(first.entry.id, "journal", undefined, order.id);
      await cancelPayable(tx, document.id, { reason: "再登録" }, owner);
      expect((await detail()).deal.cost).toBe(0n);
      const again = await post();
      await expect(attach(again.entry.id)).rejects.toThrow("すでに");
      const read = async () =>
        calculateProfit(await readProfitSources(tx, day), {}, deal.id).deals[0]!;
      expect(await read()).toMatchObject({ cost: 515000n, purchase: 500000n });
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
      await expect(attach(trade.journalEntryId!)).rejects.toThrow("発注書に案件を付けてください");
      expect((await read()).purchase).toBe(400000n);
      expect((await read()).cost).toBeGreaterThan(515000n);
      await cancelManualOpenTrade(tx, id, "発注の取消", owner);
      expect((await read()).purchase).toBe(500000n);
      // 受領分を別の案件と分けても、同じ発注書の受領なので発注残は戻らない。
      await divideDealTarget(
        tx,
        deal.id,
        { id: received!.id, amount: 200001n, otherDealId: other.id, otherAmount: 314999n },
        owner,
      );
      expect(await read()).toMatchObject({ cost: 200001n, purchase: 500000n });
    }));
  it("見積書の改訂と請求、無効、定期請求の引き継ぎ", () =>
    scenario(async ({ tx, buyer, draft, issue, attach, detail }) => {
      const quote = await issue(draft({ docType: "quote" }));
      await attach(quote.id, "invoice");
      const revision = await createQuoteRevisionDraft(
        tx,
        quote.id,
        draft({ docType: "quote" }),
        owner,
      );
      const revised = await issueInvoice(tx, revision.id, owner);
      const invoice = await issue(draft({ sourceInvoiceId: revised.id }));
      expect((await detail()).deal.sales).toBe(1000000n);
      await expect(attach(invoice.journalEntryId!)).rejects.toThrow("請求書に案件を付けてください");
      await voidInvoice(tx, invoice.id, { reason: "誤発行" }, owner);
      expect((await detail()).deal.sales).toBe(0n);
      const recurring = await createRecurringInvoice(
        tx,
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
      );
      await attach(recurring.id, "recurring");
      const made = await createRecurringInvoiceDraft(
        tx,
        { recurringInvoiceId: recurring.id, month: "2027-05" },
        { ...owner, today: "2027-05-26" },
      );
      expect((await detail()).rows.find((r) => r.id === made.invoice.id)?.status).toBe("下書き");
      await issueInvoice(tx, made.invoice.id, owner);
      expect((await detail()).deal.sales).toBe(50000n);
    }));
  it("消した案件と顧客の印を再利用し、復元時には後から付けた方を残す", () =>
    scenario(async ({ tx, deal, other, customer, attach, voucher, detail }) => {
      const entry = await postVoucherEntry(tx, voucher("100"), owner);
      const [mark] = await attach(entry.id);
      const removed = await deleteDeal(tx, revision(deal), owner);
      expect(await getDealProfit(tx, deal.id)).toBeNull();
      const [fresh] = await attachDealTargets(
        tx,
        other.id,
        [{ kind: "journal", id: entry.id }],
        owner,
      );
      await restoreDeal(tx, revision(removed), owner);
      expect((await detail()).deal.sales).toBe(0n);
      expect(
        await tx.auditLog.count({ where: { entityId: mark!.id, action: "deal_link.delete" } }),
      ).toBe(1);
      const deleted = await deleteCustomer(tx, revision(customer), owner);
      const second = await createCustomer(tx, { kind: "company", name: "架空の別顧客" }, owner);
      const replacement = await createDeal(tx, second.id, { title: "販売" }, owner);
      await attachDealTargets(tx, replacement.id, [{ kind: "journal", id: entry.id }], owner);
      await restoreCustomer(tx, revision(deleted), owner);
      expect(
        (await tx.dealLink.findUniqueOrThrow({ where: { id: fresh!.id } })).deletedAt,
      ).not.toBeNull();
    }));
  it("権限・機能・版・監査・控えの往復と進行中の件数", () =>
    scenario(async ({ tx, deal, attach, voucher }) => {
      const fields = {
        title: "架空の件名",
        orderedOn: day,
        amount: "100",
        note: "架空のメモ",
        orderNumber: "架空の注文番号",
      };
      for (const [role, customerAccess] of [
        ["viewer", false],
        ["employee", true],
        ["accountant", false],
        ["accountant", true],
      ] as const) {
        const employeeId =
          role === "employee"
            ? (
                await tx.employee.create({
                  data: {
                    id: newId(),
                    name: "架空の従業員",
                    kind: "employee",
                    birthDate: new Date("1990-01-01"),
                    basePay: 0n,
                    employmentInsured: false,
                    socialInsured: false,
                    taxColumn: "kou",
                  },
                })
              ).id
            : undefined;
        const user = await createUser(
          tx,
          { role, customerAccess, employeeId, email: newId() + "@example.invalid" },
          owner,
        );
        const write = saveDealOrder(tx, deal.id, fields, { actor: user.email });
        if (role === "accountant" && customerAccess) await write;
        else await expect(write).rejects.toThrow("権限");
      }
      const order = await saveDealOrder(tx, deal.id, fields, owner);
      await expect(
        saveDealOrder(tx, deal.id, { ...fields, id: order.id, expectedRevision: 2 }, owner),
      ).rejects.toThrow("読み込み直し");
      const item = await saveDealItem(
        tx,
        deal.id,
        { kind: "cost", occurredOn: day, description: "架空の内容", amount: "20" },
        owner,
      );
      const entry = await postVoucherEntry(tx, voucher("100"), owner);
      const [link] = await attach(entry.id);
      const before = (await countOpenFeatureWork(tx)).dealProfit;
      await saveDealPlan(tx, deal.id, { completedOn: "2026-12-30", plannedCost: "30" }, owner);
      expect((await countOpenFeatureWork(tx)).dealProfit).toBe(before - 1);
      const audits = await tx.auditLog.findMany({
        where: { entityId: { in: [order.id, item.id] } },
      });
      expect(JSON.stringify(audits)).not.toContain("架空");
      const snapshot = await exportBackupSnapshot(tx);
      const tables = readSnapshotTables(
        JSON.parse(JSON.stringify(snapshot)) as BackupSnapshot,
        backupTableSpecs(),
      );
      for (const table of ["deal_order", "deal_item", "deal_plan", "deal_link"])
        expect(tables.get(table)?.some((r) => r.dealId === deal.id)).toBe(true);
      expect(tables.get("deal_order")?.find((r) => r.id === order.id)?.amount).toBe(100n);
      await detachDealTarget(tx, deal.id, link!.id, owner);
      await setCompanyFeature(tx, "dealProfit", false, owner);
      await expect(saveDealOrder(tx, deal.id, fields, owner)).rejects.toThrow("オン");
      expect(
        await featureBackupDenial(tx, { role: "accountant", customerAccess: false }),
      ).toBeTruthy();
    }));
});
