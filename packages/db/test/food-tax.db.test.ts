import { LedgerValidationError, type CalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  createRecurringItem,
  createUser,
  expensePostingTaxes,
  expenseReportLines,
  listExpenseItems,
  loadStoredEntry,
  newId,
  postRecurringOccurrence,
  postSimpleEntry,
  postVoucherEntry,
  previewVoucherCopyTax,
  saveExpenseItem,
  saveExpenseReport,
  toDbDate,
  voidJournalEntryWithOpenDate,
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
});
