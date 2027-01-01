// Requires features: books
import { LedgerValidationError, type CalendarDate } from "@niho-finance/ledger";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createRecurringInvoice,
  createRecurringInvoiceDraft,
  createRecurringItem,
  createUser,
  documentFoodRate,
  expensePostingTaxes,
  expenseReportLines,
  getReceiptPdfDataById,
  getRecurringInvoiceDetail,
  issueSaleReceipt,
  listExpenseItems,
  loadActionCenter,
  loadExpenseReadings,
  loadInvoiceDraftInput,
  loadRecurringInvoiceFormOptions,
  loadStoredEntry,
  newId,
  pauseRecurringInvoice,
  postRecurringOccurrence,
  postSimpleEntry,
  postVoucherEntry,
  previewVoucherCopyTax,
  registerDocument,
  resumeRecurringInvoice,
  runRecurringInvoiceAutomation,
  saveExpenseItem,
  saveExpenseReport,
  setDocumentApprovalTypes,
  toDbDate,
  updateRecurringInvoice,
  voidJournalEntryWithOpenDate,
  type RecurringInvoiceInput,
  type SimpleEntryFormInput,
  type VoucherLineFormInput,
} from "../src";
import type { Prisma } from "../src/prisma";
import { hasTestDatabase } from "./support/database";
import { rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const actor = "tester@example.com";
const rollback = new Error("roll back the food tax fixtures");

type Tax = NonNullable<Parameters<typeof createFiscalYear>[1]["tax"]>;
const EXCLUSIVE: Tax = { consumptionTax: "general", accountingMethod: "tax_exclusive" };
const INCLUSIVE: Tax = { consumptionTax: "general", accountingMethod: "tax_inclusive" };

/**
 * Years from 第 1 期 to past the 1% period, each ending on 4-30: the first and the last day of the
 * period are inside a year. Other files have years of these dates too, so those are taken over.
 */
async function openYears(tx: Prisma.TransactionClient, tax: Tax) {
  const open = { ...tax, status: "open", lockedThrough: null } as const;
  await tx.fiscalYear.updateMany({
    where: { no: 1 },
    data: { ...open, endDate: toDbDate("2027-04-30") },
  });
  for (const [no, year] of [
    [527, 2027],
    [528, 2028],
    [529, 2029],
  ] as const) {
    const startDate = `${year}-05-01` as CalendarDate;
    const endDate = `${year + 1}-04-30` as CalendarDate;
    const row = await tx.fiscalYear.findFirst({
      where: { no: { not: 1 }, startDate: toDbDate(`${year}-04-01`) },
    });
    if (row) {
      await tx.fiscalYear.update({
        where: { id: row.id },
        data: { ...open, startDate: toDbDate(startDate), endDate: toDbDate(endDate) },
      });
    } else await createFiscalYear(tx, { no, startDate, endDate, tax });
  }
}

/** 飲食料品 1%（2027-04-01〜2029-03-31, 02 §3） through the writes, in a transaction rolled back. */
describe.skipIf(!hasTestDatabase)("飲食料品の税率 1%", () => {
  async function inBook(
    tax: Tax,
    run: (tx: Prisma.TransactionClient, refs: SeededRefs) => Promise<void>,
  ) {
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          await openYears(tx, tax);
          await run(tx, await seededRefs(tx));
          throw rollback;
        },
        { timeout: 30_000 },
      ),
    ).rejects.toBe(rollback);
  }

  async function purchase(
    tx: Prisma.TransactionClient,
    refs: SeededRefs,
    overrides: Partial<Extract<SimpleEntryFormInput, { type: "expense" }>>,
  ) {
    const wallet = await tx.wallet.findFirstOrThrow({ where: { name: "架空カード" } });
    return postSimpleEntry(
      tx,
      {
        type: "expense",
        entryDate: "2027-04-01",
        description: "架空の差し入れ",
        counterpart: `wallet:${wallet.id}`,
        accountId: refs.account("5330"),
        amount: "10100",
        taxCategoryCode: "purchase_1r",
        segmentId: refs.segment("corporate"),
        partnerId: "",
        memoTagIds: [],
        ...overrides,
      },
      { actor },
    );
  }

  const linesOf = async (tx: Prisma.TransactionClient, id: string) =>
    (await loadStoredEntry(tx, id)).lines.map((line) => [
      line.side,
      line.amount,
      line.taxCategoryCode,
      line.taxAmount,
    ]);

  it("books 1%, 8% and 10% of one purchase in both accounting methods", async () => {
    const rates = [
      ["purchase_1r", 10_000n, 100n],
      ["purchase_8r", 10_000n, 800n],
      ["purchase_10", 10_000n, 1_000n],
    ] as const;
    for (const tax of [INCLUSIVE, EXCLUSIVE]) {
      await inBook(tax, async (tx, refs) => {
        const separate = tax === EXCLUSIVE;
        const line = (overrides: Partial<VoucherLineFormInput>): VoucherLineFormInput => ({
          side: "debit",
          accountId: refs.account("5330"),
          subAccountId: "",
          amount: "0",
          taxCategoryCode: "na",
          segmentId: refs.segment("corporate"),
          partnerId: "",
          description: "",
          ...overrides,
        });
        const entry = await postVoucherEntry(
          tx,
          {
            kind: "normal",
            entryDate: "2027-04-01",
            description: "架空の買い物",
            partnerId: "",
            memoTagIds: [],
            lines: [
              ...rates.map(([taxCategoryCode, net, contained]) =>
                line({ taxCategoryCode, amount: String(separate ? net : net + contained) }),
              ),
              ...(separate
                ? [line({ accountId: refs.account("1400"), amount: "1900", segmentId: "" })]
                : []),
              line({
                side: "credit",
                accountId: refs.account("2110"),
                amount: "31900",
                segmentId: "",
              }),
            ],
          },
          { actor },
        );
        const stored = await linesOf(tx, entry.id);
        expect(stored.slice(0, 3)).toEqual(
          rates.map(([code, net, contained]) => [
            "debit",
            separate ? net : net + contained,
            code,
            contained,
          ]),
        );
        const sum = (side: string) =>
          stored.reduce((total, row) => (row[0] === side ? total + (row[1] as bigint) : total), 0n);
        expect(sum("debit")).toBe(31_900n);
        expect(sum("credit")).toBe(31_900n);
      });
    }
  });

  it("books a tax of 0 yen, the creditable share without an invoice, and nothing before the first day", () =>
    inBook(EXCLUSIVE, async (tx, refs) => {
      const small = await purchase(tx, refs, { amount: "50" });
      expect((await linesOf(tx, small.id))[0]).toEqual(["debit", 50n, "purchase_1r", 0n]);
      const transitional = await purchase(tx, refs, { taxCategoryCode: "purchase_1r_ni" });
      expect(await linesOf(tx, transitional.id)).toEqual([
        ["debit", 10_030n, "purchase_1r_ni", 100n],
        ["debit", 70n, "na", 0n],
        ["credit", 10_100n, "na", 0n],
      ]);
      const early = await rejectionOf(purchase(tx, refs, { entryDate: "2027-03-31" }));
      expect(early).toBeInstanceOf(LedgerValidationError);
      expect((early as LedgerValidationError).errors[0]?.field).toBe("taxCategoryCode");
      await expect(purchase(tx, refs, { entryDate: "2029-04-01" })).resolves.toBeTruthy();
    }));

  it("cancels 8% of March 2027 in April, and 1% of March 2029 in April, with their own rates", () =>
    inBook(INCLUSIVE, async (tx, refs) => {
      for (const [entryDate, next, taxCategoryCode, amount, contained] of [
        ["2027-03-31", "2027-04-01", "purchase_8r", "10800", 800n],
        ["2029-03-31", "2029-04-01", "purchase_1r", "10100", 100n],
      ] as const) {
        const entry = await purchase(tx, refs, { entryDate, taxCategoryCode, amount });
        // March is closed, so the reversal is dated on the first open day.
        await tx.fiscalYear.update({
          where: { id: entry.fiscalYearId },
          data: { lockedThrough: toDbDate(entryDate) },
        });
        const { reversal } = await voidJournalEntryWithOpenDate(
          tx,
          entry.id,
          { reason: "架空の取消" },
          { actor },
        );
        expect(reversal.entryDate).toBe(next);
        expect((await linesOf(tx, reversal.id))[0]).toEqual([
          "credit",
          BigInt(amount),
          taxCategoryCode,
          contained,
        ]);
      }
    }));

  it("moves the tax of a copied voucher with its date, except for what was chosen in the period", () =>
    inBook(EXCLUSIVE, async (tx, refs) => {
      const copied = async (entryDate: CalendarDate, code: string, amount: string, to: string) => {
        const entry = await purchase(tx, refs, { entryDate, taxCategoryCode: code, amount });
        const { no, lines } = await loadStoredEntry(tx, entry.id);
        const copy = await previewVoucherCopyTax(
          tx,
          { entryDate, no, accountingMethod: "tax_exclusive", lines },
          to as CalendarDate,
        );
        return copy.lines[0]?.taxCategoryCode;
      };
      expect(await copied("2028-04-01", "purchase_8r", "10800", "2028-05-01")).toBe("purchase_8r");
      expect(await copied("2028-04-01", "purchase_1r", "10100", "2029-04-01")).toBe("purchase_8r");
      expect(await copied("2027-03-31", "purchase_8r", "10800", "2027-04-01")).toBe("purchase_1r");
    }));

  it("keeps the 8% saved in a 定期取引, and posts its 1% at 8% outside the period", () =>
    inBook(INCLUSIVE, async (tx, refs) => {
      const wallet = await tx.wallet.findFirstOrThrow({
        where: { kind: "bank", importer: null, isActive: true },
      });
      const posted = async (taxCategoryCode: string, month: string, today: CalendarDate) => {
        const item = await createRecurringItem(
          tx,
          {
            name: `架空の定期便 ${taxCategoryCode} ${month}`,
            direction: "withdrawal",
            amount: "5,400",
            frequency: "monthly",
            dayOfMonth: "1",
            startDate: `${month}-01`,
            walletId: wallet.id,
            accountId: refs.account("5330"),
            taxCategoryCode,
            segmentId: refs.segment("corporate"),
          },
          { actor },
        );
        const { entry } = await postRecurringOccurrence(
          tx,
          { recurringItemId: item.id, month, amount: "5,400" },
          { actor, today },
        );
        return (await linesOf(tx, entry.id))[0]?.slice(2);
      };
      expect(await posted("purchase_8r", "2027-04", "2027-04-02")).toEqual(["purchase_8r", 400n]);
      expect(await posted("purchase_1r", "2027-05", "2027-05-02")).toEqual(["purchase_1r", 53n]);
      expect(await posted("purchase_1r", "2029-04", "2029-04-02")).toEqual(["purchase_8r", 400n]);
    }));

  it("takes 1% in an expense report from its first day, with the same rules as 8%", () =>
    inBook(EXCLUSIVE, async (tx, refs) => {
      const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
      const employee = await tx.employee.create({
        data: {
          id: newId(),
          name: "架空 申請者",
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
        { email: "food@example.com", role: "employee", employeeId: employee.id },
        { actor: owner.email },
      );
      const item = await saveExpenseItem(
        tx,
        {
          name: "架空の飲食",
          isActive: true,
          transportDefault: false,
          accountId: refs.account("5330"),
          taxCategoryCode: "purchase_8r",
        },
        owner.email,
      );
      expect((await listExpenseItems(tx)).some((row) => row.id === item.id)).toBe(true);
      const line = {
        itemId: item.id,
        description: "架空の飲み物",
        spentOn: "2027-04-01",
        amount: "10100",
        taxRate: "1",
        registration: "registered",
      };
      const lines = (...overrides: object[]) =>
        overrides.map((override) => ({ ...line, ...override }));
      const claimant = { id: member.id, email: member.email, role: "employee" as const };
      const report = await saveExpenseReport(
        tx,
        { title: "架空の精算", lines: lines({}, { taxRate: "8" }) },
        claimant,
      );
      const saved = expenseReportLines(
        (await tx.expenseReport.findUniqueOrThrow({ where: { id: report } })).lines,
      );
      expect(saved.map((row) => row.taxRate)).toEqual(["1", "8"]);
      expect(() =>
        saveExpenseReport(
          tx,
          { title: "架空の精算", lines: lines({ spentOn: "2027-03-31" }) },
          claimant,
        ),
      ).toThrow("税率 1% は利用日が 2027/04/01 以後の経費で選んでください");
      const taxes = await expensePostingTaxes(
        tx,
        expenseReportLines(lines({}, { registration: "none" }, { taxRate: undefined })),
      );
      expect(taxes.map((tax) => tax.selected?.code)).toEqual([
        "purchase_1r",
        "purchase_1r_ni",
        "purchase_1r",
      ]);
    }));

  async function customer(tx: Prisma.TransactionClient) {
    const { id } = await tx.partner.create({
      data: { id: newId(), name: "架空の食堂", kind: "customer" },
    });
    return id;
  }
  const noDelivery = () => Promise.resolve(null);

  it("issues a receipt of a 1% sale as 軽減税率 with its own tax", () =>
    inBook(EXCLUSIVE, async (tx, refs) => {
      const wallet = await tx.wallet.findFirstOrThrow({
        where: { kind: "bank", importer: null, isActive: true },
      });
      const receiptOf = async (taxCategoryCode: string, amount: string) => {
        const entry = await postSimpleEntry(
          tx,
          {
            type: "income",
            timing: "settled",
            counterpart: `wallet:${wallet.id}`,
            entryDate: "2027-04-01",
            description: "架空の弁当の売上",
            amount,
            taxCategoryCode,
            accountId: refs.account("4040"),
            segmentId: refs.segment("corporate"),
          },
          { actor },
        );
        const today = "2027-04-02";
        const receipt = await issueSaleReceipt(
          tx,
          entry.id,
          { issueDate: today },
          { actor, today },
        );
        return getReceiptPdfDataById(tx, receipt.id);
      };
      expect(await receiptOf("sales_1r", "10100")).toMatchObject({
        amountExclusive: 10_000n,
        taxTotal: 100n,
        rates: [
          {
            taxCategoryCode: "sales_1r",
            ratePercent: 1,
            reduced: true,
            taxable: true,
            taxAmount: 100n,
            label: "1%（軽減）",
          },
        ],
      });
      expect(await receiptOf("sales_1r", "50")).toMatchObject({
        rates: [{ ratePercent: 1, taxable: true, amountInclusive: 50n, taxAmount: 0n }],
      });
      expect(await receiptOf("sales_out", "50")).toMatchObject({
        rates: [{ taxable: false, reduced: false, label: "不課税" }],
      });
    }));

  it("stops an 8% 定期請求 saved in March at a draft of 1%, until it is saved again", () =>
    inBook(EXCLUSIVE, async (tx) => {
      const partnerId = await customer(tx);
      await setDocumentApprovalTypes(tx, [], actor);
      const template = (taxCategoryCode: string): RecurringInvoiceInput => ({
        name: `架空の弁当 ${taxCategoryCode}`,
        partnerId,
        title: "架空の弁当",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        lines: [{ name: "弁当", quantity: "1", unit: "式", unitPrice: "10000", taxCategoryCode }],
        automation: "issue",
        frequency: "monthly",
        issueDay: "10",
        targetMonthOffset: "0",
        dueMonths: "1",
        dueDay: "31",
        startDate: "2027-03-01",
        endDate: "",
      });
      // 自動処理 needs a user who may issue.
      const owner = "owner@example.com";
      const create = async (code: string, today: CalendarDate) =>
        (await createRecurringInvoice(tx, template(code), { actor: owner, today })).id;
      const runOn = async (id: string, date: CalendarDate) => {
        await runRecurringInvoiceAutomation(tx, date, noDelivery);
        const run = await tx.recurringInvoiceRun.findUniqueOrThrow({
          where: { recurringInvoiceId_date: { recurringInvoiceId: id, date: toDbDate(date) } },
          include: { invoice: true },
        });
        const lines = run.invoice?.lines as { taxCategoryCode: string }[];
        return { ...run, codes: lines.map((line) => line.taxCategoryCode) };
      };
      const food = await create("sales_8r", "2027-03-05");
      const plain = await create("sales_10", "2027-03-05");
      const reason = "飲食料品の税率が変わりました。下書きを確かめて発行してください";

      expect(await runOn(food, "2027-03-10")).toMatchObject({ reason: null, codes: ["sales_8r"] });
      const next = await getRecurringInvoiceDetail(tx, food, { today: "2027-04-02" });
      expect(next?.totals?.total).toBe(10_100n);
      expect(next?.lines[0]).toMatchObject({ taxCategoryCode: "sales_1r", reduced: true });

      const stopped = await runOn(food, "2027-04-10");
      expect(stopped).toMatchObject({
        stage: "draft",
        reason,
        codes: ["sales_1r"],
        invoice: { status: "draft", total: 10_100n },
      });
      await runRecurringInvoiceAutomation(tx, "2027-04-11", noDelivery);
      expect(await tx.invoice.findUnique({ where: { id: stopped.invoiceId! } })).toMatchObject({
        status: "draft",
      });
      const { items } = await loadActionCenter(tx, "2027-04-11");
      expect(items.filter((row) => row.key === `invoice:${stopped.invoiceId}`)).toMatchObject([
        { status: "自動の請求を確認", detail: reason },
      ]);
      expect(await runOn(plain, "2027-04-10")).toMatchObject({
        reason: null,
        invoice: { status: "issued" },
      });

      // The same template saved again in April means its 8%.
      await updateRecurringInvoice(tx, food, template("sales_8r"), {
        actor: owner,
        today: "2027-04-12",
      });
      expect(await runOn(food, "2027-05-10")).toMatchObject({
        reason: null,
        codes: ["sales_8r"],
        invoice: { status: "issued", total: 10_800n },
      });
    }));

  it("makes a 定期請求's draft by hand at 1%, and starts its form and a copy's from 1%", () =>
    inBook(EXCLUSIVE, async (tx) => {
      const partnerId = await customer(tx);
      const line = {
        name: "弁当",
        quantity: "1",
        unit: "式",
        unitPrice: "10000",
        taxCategoryCode: "sales_8r",
      };
      const { id } = await createRecurringInvoice(
        tx,
        {
          name: "架空の弁当",
          partnerId,
          title: "",
          pricesIncludeTax: false,
          note: "",
          revenueAccountId: "",
          segmentId: "",
          lines: [line],
          frequency: "monthly",
          issueDay: "10",
          targetMonthOffset: "0",
          dueMonths: "1",
          dueDay: "31",
          startDate: "2027-03-01",
          endDate: "",
        },
        { actor, today: "2027-03-05" },
      );
      // 停止 and 再開 do not save the lines again.
      await pauseRecurringInvoice(tx, id, { actor });
      await resumeRecurringInvoice(tx, id, { actor });
      const { invoice: draft } = await createRecurringInvoiceDraft(
        tx,
        { recurringInvoiceId: id, month: "2027-04" },
        { actor, today: "2027-04-10" },
      );
      expect((await loadInvoiceDraftInput(tx, draft.id))?.values.lines).toMatchObject([
        { taxCategoryCode: "sales_1r" },
      ]);
      const { invoice: march } = await createRecurringInvoiceDraft(
        tx,
        { recurringInvoiceId: id, month: "2027-03" },
        { actor, today: "2027-03-10" },
      );
      for (const from of [{ id }, { from: march.id }]) {
        for (const [today, code] of [
          ["2027-03-31", "sales_8r"],
          ["2027-04-01", "sales_1r"],
        ] as const) {
          const form = await loadRecurringInvoiceFormOptions(tx, { today, ...from });
          expect(form?.values.lines.map((row) => row.taxCategoryCode)).toEqual([code]);
        }
      }
    }));

  it("offers the 1% read from a receipt to an expense report, and its rate to the forms", () =>
    inBook(EXCLUSIVE, async (tx) => {
      const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
      const claimant = { id: owner.id, email: owner.email, role: "owner" as const };
      const readingOf = async (rates: [number, string][]) => {
        const total = rates.reduce((sum, [, amount]) => sum + BigInt(amount), 0n).toString();
        const { document } = await registerDocument(
          tx,
          {
            kind: "receipt",
            source: "upload",
            mime: "image/jpeg",
            storageKey: `documents/${newId()}.jpg`,
            byteSize: 10,
            sha256: randomBytes(32).toString("hex"),
            originalName: "架空.jpg",
          },
          { actor: owner.email, expenseUploaderId: owner.id, staging: "staged" },
        );
        const { extraction } = await tx.document.update({
          where: { id: document.id },
          data: {
            extraction: {
              version: 1,
              status: "proposed",
              provider: "recorded",
              model: "recorded",
              readAt: "2027-04-02T00:00:00.000Z",
              reading: {
                documentType: "receipt",
                legible: true,
                issuerName: "架空の店",
                registrationNumber: null,
                registrationNumberAsPrinted: null,
                transactionDate: "2027-04-01",
                transactionDateAsPrinted: null,
                currency: "JPY",
                totalAmount: total,
                rates: rates.map(([ratePercent, amount]) => ({
                  ratePercent,
                  amount,
                  taxIncluded: true,
                  taxAmount: null,
                  inclusiveAmount: amount,
                })),
                description: null,
              },
              issues: [],
            },
          },
        });
        const [fields] = await loadExpenseReadings(tx, [document.id], claimant);
        return {
          rates: fields && "rates" in fields ? fields.rates : null,
          food: documentFoodRate(extraction),
        };
      };
      expect(
        await readingOf([
          [10, "1100"],
          [8, "1080"],
          [1, "1010"],
        ]),
      ).toEqual({
        rates: [
          { rate: 10, amount: "1100" },
          { rate: 8, amount: "1080" },
          { rate: 1, amount: "1010" },
        ],
        food: null,
      });
      expect(
        await readingOf([
          [10, "1100"],
          [1, "1010"],
        ]),
      ).toMatchObject({ rates: [{ rate: 10 }, { rate: 1 }], food: 1 });
      expect((await readingOf([[8, "1080"]])).food).toBe(8);
      expect((await readingOf([[10, "1100"]])).food).toBeNull();
    }));
});
