// Requires features: customers deal-profit books invoicing expenses
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  addStandardAccounts,
  attachDealTargets,
  createCustomer,
  createDeal,
  createInvoiceDraft,
  createPartner,
  createUser,
  createWallet,
  deleteDeal,
  expenseDealNames,
  expenseDealOptions,
  expenseReportLines,
  getExpenseReport,
  getTargetDeals,
  issueInvoice,
  listExpenseItems,
  loadDocumentDeal,
  markInvoiceSent,
  newId,
  postSimpleEntry,
  registerDocument,
  registerPayable,
  registerWalletTransaction,
  saveDealOrder,
  saveDealPlan,
  saveExpenseReport,
  saveWithDeal,
  searchDealTargets,
  setCompanyFeature,
  submitExpenseClaim,
  transitionExpenseReport,
  type Tx,
  type InvoiceDraftInput,
} from "../src";
import { fromDbDate, toDbDate } from "../src/dates";
import { postJournalEntriesInTransaction } from "../src/journal";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs } from "./support/refs";

const owner = { actor: "owner@example.com" };
const day = "2027-05-12" as const;
const rollback = new Error("rollback");

async function fixture(tx: Tx) {
  await setCompanyFeature(tx, "customers", true, owner);
  await setCompanyFeature(tx, "dealProfit", true, owner);
  const customer = await createCustomer(tx, { kind: "company", name: "架空商事" }, owner);
  const deal = await createDeal(tx, customer.id, { title: "試作" }, owner);
  const vendor = await createPartner(tx, { kind: "vendor", name: "架空の仕入先" }, owner);
  const wallet = await createWallet(tx, { kind: "bank", name: "架空銀行" }, owner);
  if (!(await tx.account.findFirst({ where: { code: "5000" } })))
    await addStandardAccounts(tx, ["5000"], owner);
  const refs = await seededRefs(tx);
  const year = await createFiscalYear(tx, {
    no: 8614,
    startDate: "2027-04-01",
    endDate: "2028-03-31",
    tax: { accountingMethod: "tax_exclusive", consumptionTax: "general" },
  });
  const save = (run: (tx: Tx) => Promise<{ id: string }>, purchaseOrderId?: string) =>
    saveWithDeal(tx, run, { kind: "journal", dealId: deal.id, purchaseOrderId }, owner);
  const simple = (t: Tx, code = "5000") =>
    postSimpleEntry(
      t,
      {
        type: "expense",
        entryDate: day,
        description: "架空の購入",
        amount: "1100",
        accountId: refs.account(code),
        taxCategoryCode: "purchase_10",
        segmentId: refs.segment("contract"),
        partnerId: vendor.id,
        counterpart: "wallet:" + wallet.id,
      },
      owner,
    );
  const statement = async (t: Tx) => {
    const line = await t.walletTransaction.create({
      data: {
        id: newId(),
        walletId: wallet.id,
        txnDate: toDbDate(day),
        amount: -1100n,
        descriptionRaw: "架空の仕入",
        externalId: newId(),
      },
    });
    return (
      await registerWalletTransaction(
        t,
        line.id,
        {
          lines: [
            {
              accountId: refs.account("5000"),
              amount: "",
              taxCategoryCode: "purchase_10",
              segmentId: refs.segment("contract"),
            },
          ],
        },
        owner,
      )
    ).entry;
  };
  const payable = async (t: Tx) => {
    const { document } = await registerDocument(
      t,
      {
        storageKey: "documents/" + newId() + ".pdf",
        sha256: randomBytes(32).toString("hex"),
        mime: "application/pdf",
        byteSize: 100,
        originalName: "架空の請求書.pdf",
        source: "upload",
      },
      owner,
    );
    return (
      await registerPayable(
        t,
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
      )
    ).entry;
  };
  const draft = (partnerId: string): InvoiceDraftInput => ({
    partnerId,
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
  });
  return {
    tx,
    deal,
    customer,
    vendor,
    refs,
    wallet,
    year,
    save,
    simple,
    statement,
    payable,
    draft,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function scenario(run: (f: Fixture) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await run(await fixture(tx));
        throw rollback;
      },
      { timeout: 60000 },
    ),
  ).rejects.toBe(rollback);
}
describe.skipIf(!hasTestDatabase)("入力と案件", () => {
  it("手入力・明細・支払の仕訳と印を同時に登録し、発注残を減らす", () =>
    scenario(async ({ tx, deal, vendor, save, simple, statement, payable, draft }) => {
      const order = await createInvoiceDraft(
        tx,
        {
          ...draft(vendor.id),
          docType: "purchase_order",
          deliveryDeadline: "2027-05-20",
          deliveryPlace: "架空の倉庫",
          dueDate: "2027-05-31",
          paymentMethod: "cash",
        },
        owner,
      );
      await issueInvoice(tx, order.id, owner);
      await markInvoiceSent(tx, order.id, { sentTo: "郵送" }, owner);
      await attachDealTargets(tx, deal.id, [{ id: order.id, kind: "invoice" }], owner);
      const orders = async () => (await loadDocumentDeal(tx, { orders: true })).orders;
      const before = (await orders())?.find((o) => o.id === order.id);
      expect(before).toMatchObject({ partnerId: vendor.id, dealIds: [deal.id] });
      const entries = [await save(simple), await save(statement), await save(payable, order.id)];
      for (const { id } of entries)
        expect(await getTargetDeals(tx, { kind: "journal", id })).toMatchObject({
          deals: [{ id: deal.id }],
        });
      // 支払予定は税込で発注額の半分。残りの数え方（税込・税抜）は今日の会計期間で決まる。
      const after = (await orders())?.find((o) => o.id === order.id);
      expect(after!.remaining * 2n).toBe(before!.remaining);
    }));
  it("登録失敗・発注書の検証失敗で仕訳と印を戻す", async () => {
    const db = testPrisma();
    const before = await db.journalEntry.count();
    const links = await db.dealLink.count();
    for (const name of ["simple", "statement", "payable"] as const) {
      await expect(
        db.$transaction(
          async (tx) => {
            const f = await fixture(tx);
            await f.save(f[name], newId());
          },
          { timeout: 60000 },
        ),
      ).rejects.toThrow("発注書");
      expect(await db.journalEntry.count()).toBe(before);
      expect(await db.dealLink.count()).toBe(links);
    }
    await expect(
      db.$transaction(
        async (tx) => {
          const { save, simple } = await fixture(tx);
          await save((t) => simple(t, "2100"));
        },
        { timeout: 60000 },
      ),
    ).rejects.toThrow();
    expect(await db.journalEntry.count()).toBe(before);
    expect(await db.dealLink.count()).toBe(links);
  });
  it("費用のない振替と顧客を扱わない経理を断る", () =>
    scenario(async ({ tx, deal, wallet, save, simple }) => {
      const other = await createWallet(tx, { name: "架空の口座", kind: "bank" }, owner);
      await expect(
        save((t) =>
          postSimpleEntry(
            t,
            {
              type: "transfer",
              fromWalletId: wallet.id,
              toWalletId: other.id,
              entryDate: day,
              description: "振替",
              amount: "100",
            },
            owner,
          ),
        ),
      ).rejects.toThrow("売上か費用の取引にだけ案件を付けられます");
      const user = await createUser(
        tx,
        { role: "accountant", customerAccess: false, email: newId() + "@example.invalid" },
        owner,
      );
      await expect(
        saveWithDeal(tx, simple, { kind: "journal", dealId: deal.id }, { actor: user.email }),
      ).rejects.toThrow("権限");
    }));
  it("申請時に対象を確認し、承認時は完了した案件だけを付け、削除済みは飛ばす", () =>
    scenario(async ({ tx, deal, customer }) => {
      await setCompanyFeature(tx, "expenseRequests", true, owner);
      const approver = await createUser(
        tx,
        { role: "accountant", customerAccess: false, email: newId() + "@example.invalid" },
        owner,
      );
      const employee = await tx.employee.create({
        data: {
          id: newId(),
          name: "架空の従業員",
          kind: "employee",
          birthDate: new Date("1998-01-01"),
          basePay: 0n,
          employmentInsured: false,
          socialInsured: false,
          taxColumn: "kou",
        },
      });
      const member = await createUser(
        tx,
        {
          role: "employee",
          employeeId: employee.id,
          managerId: approver.id,
          email: newId() + "@example.invalid",
        },
        owner,
      );
      const actor = { id: member.id, email: member.email, role: "employee" as const };
      const reviewer = { id: approver.id, email: approver.email, role: "accountant" as const };
      const removed = await createDeal(tx, customer.id, { title: "架空の案件" }, owner);
      for (const d of [deal, removed])
        await saveDealOrder(tx, d.id, { title: "受注", orderedOn: day, amount: "100" }, owner);
      const item = (await listExpenseItems(tx)).find((row) => row.transportDefault)!;
      const line = (dealId: string) => ({
        dealId,
        spentOn: day,
        itemId: item.id,
        description: "架空の交通費",
        amount: "1100",
      });
      const draft = (ids: string[]) =>
        saveExpenseReport(tx, { title: "架空の申請", lines: ids.map(line) }, actor);
      const submit = (id: string) => transitionExpenseReport(tx, id, "submit", "", actor);
      const id = await draft([deal.id, removed.id]);
      expect(await expenseDealOptions(tx)).toContainEqual({
        id: deal.id,
        title: deal.title,
        customer: customer.name,
      });
      await submit(id);
      await saveDealPlan(tx, deal.id, { completedOn: "2026-12-30" }, owner);
      await deleteDeal(tx, { id: removed.id, expectedRevision: removed.revision }, owner);
      await transitionExpenseReport(tx, id, "approve", "", reviewer);
      const report = await getExpenseReport(tx, id, actor);
      expect(report?.claims).toHaveLength(2);
      expect(await expenseDealNames(tx, expenseReportLines(report!.lines))).toEqual([
        { id: deal.id, title: deal.title, customer: customer.name },
      ]);
      const links = await tx.dealLink.findMany({
        where: { dealId: { in: [deal.id, removed.id] } },
      });
      expect(links).toMatchObject([{ dealId: deal.id, createdById: approver.id }]);
      expect(
        await tx.auditLog.count({
          where: { action: "deal_link.create", actor: reviewer.email, entityId: links[0]!.id },
        }),
      ).toBe(1);
      const next = await draft([deal.id]);
      await expect(submit(next)).rejects.toMatchObject({
        message: "案件を選び直してください",
        field: "lines.0.dealId",
      });
      await setCompanyFeature(tx, "dealProfit", false, owner);
      expect(await expenseDealOptions(tx)).toBeNull();
      await submit(next);
      expect(
        expenseReportLines((await getExpenseReport(tx, next, actor))!.lines)[0]?.dealId,
      ).toBeUndefined();
    }));
  it("申請の承認と案件付きの登録が重なっても、どちらも登録できる", async () => {
    const db = testPrisma();
    const company = await db.company.findFirstOrThrow();
    const user = await db.user.findUniqueOrThrow({ where: { email: owner.actor } });
    const actor = { id: user.id, email: user.email, role: "owner" as const };
    for (const key of ["customers", "dealProfit", "expenseRequests"] as const)
      await setCompanyFeature(db, key, true, owner);
    const customer = await createCustomer(db, { kind: "company", name: "架空の同時登録" }, owner);
    const deal = await createDeal(db, customer.id, { title: "試作" }, owner);
    await saveDealOrder(db, deal.id, { title: "受注", orderedOn: day, amount: "100" }, owner);
    const { startDate } = await db.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
    const spentOn = fromDbDate(startDate);
    const item = (await listExpenseItems(db)).find((row) => row.transportDefault)!;
    const line = {
      dealId: deal.id,
      itemId: item.id,
      spentOn,
      description: "交通費",
      amount: "500",
    };
    const reportId = await saveExpenseReport(db, { title: "同時登録", lines: [line] }, actor);
    const claim = {
      ...line,
      accountId: item.accountId,
      taxCategoryCode: "purchase_10",
      claimantId: user.id,
      segmentId: (await seededRefs(db)).segment("corporate"),
    };
    try {
      let approving: Promise<unknown> = Promise.resolve();
      const saving = db.$transaction(async (tx) => {
        await saveWithDeal(
          tx,
          async (t) => {
            approving = db.$transaction(async (other) => {
              // ほかのテストが残した利用者を承認者にせず、申請と同時に承認する。
              const others = { id: { not: user.id } };
              await other.user.updateMany({ where: others, data: { isActive: false } });
              const result = await transitionExpenseReport(other, reportId, "submit", "", actor);
              expect(result.status).toBe("payable");
              throw rollback;
            });
            approving.catch(() => {});
            await vi.waitFor(
              async () => {
                const [row] = await db.$queryRaw<[{ blocked: bigint }]>`
                  SELECT count(*) AS blocked FROM pg_stat_activity
                  WHERE datname = current_database() AND wait_event_type = 'Lock'`;
                expect(row.blocked).toBeGreaterThan(0n);
              },
              { timeout: 4000 },
            );
            return (await submitExpenseClaim(t, claim, owner)).entry;
          },
          { kind: "journal", dealId: deal.id },
          owner,
        );
        throw rollback;
      });
      await expect(saving).rejects.toBe(rollback);
      await expect(approving).rejects.toBe(rollback);
    } finally {
      // 申請と案件の履歴は消せないので、取り消しと論理削除で片付ける。
      const deleted = { deletedAt: new Date(), deletedById: user.id };
      await transitionExpenseReport(db, reportId, "void", "", actor);
      await db.dealOrder.deleteMany({ where: { dealId: deal.id } });
      await db.deal.update({ where: { id: deal.id }, data: deleted });
      await db.customer.update({ where: { id: customer.id }, data: deleted });
      await db.company.update({
        where: { id: company.id },
        data: {
          customersEnabled: company.customersEnabled,
          dealProfitEnabled: company.dealProfitEnabled,
          expenseRequestsEnabled: company.expenseRequestsEnabled,
        },
      });
    }
  });
  it("原価は売上原価と外注費を出し、ほかの費用は選んだときだけ出す", () =>
    scenario(async ({ tx, deal, simple }) => {
      const cost = await simple(tx);
      const outsourced = await simple(tx, "5100");
      const supplies = await simple(tx, "5330");
      const search = async (includeOther = false) =>
        (
          await searchDealTargets(tx, undefined, { side: "cost", from: day, to: day, includeOther })
        ).rows
          .map((r) => r.id)
          .sort();
      expect(await search()).toEqual([cost.id, outsourced.id].sort());
      expect(await search(true)).toEqual([cost.id, outsourced.id, supplies.id].sort());
      await attachDealTargets(tx, deal.id, [{ kind: "journal", id: cost.id }], owner);
      expect(await search(true)).toEqual([outsourced.id, supplies.id].sort());
    }));
  it("同じ日付の書類と取引を重複なく次のページに送る", () =>
    scenario(async ({ tx, deal, refs, year, draft }) => {
      const buyer = await createPartner(tx, { kind: "customer", name: "架空の請求先" }, owner);
      const doc = await createInvoiceDraft(tx, draft(buyer.id), owner);
      const input = {
        entryDate: day,
        kind: "normal" as const,
        description: "架空の制作",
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
      const entries = await postJournalEntriesInTransaction(
        tx,
        year,
        Array.from({ length: 51 }, () => input),
        owner.actor,
      );
      const filter = { side: "sales" as const, from: day, to: day, q: "架空の制作" };
      const first = await searchDealTargets(tx, undefined, filter);
      const second = await searchDealTargets(tx, undefined, { ...filter, cursor: first.rows[49]! });
      expect([first.rows.length, first.more, second.rows.length, second.more]).toEqual([
        50,
        true,
        2,
        false,
      ]);
      expect([...first.rows, ...second.rows].map((r) => r.id).sort()).toEqual(
        [doc.id, ...entries.map((e) => e.id)].sort(),
      );
      await attachDealTargets(
        tx,
        deal.id,
        [
          { kind: "invoice", id: doc.id },
          ...first.rows.slice(1).map(({ id, kind }) => ({ id, kind })),
        ],
        owner,
      );
      expect((await searchDealTargets(tx, undefined, filter)).rows.map((r) => r.id)).toEqual(
        second.rows.map((r) => r.id),
      );
    }));
});
