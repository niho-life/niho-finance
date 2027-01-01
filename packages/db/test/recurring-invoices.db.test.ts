// Requires features: invoicing
import type { CalendarDate } from "@niho-finance/ledger";
import type { PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  runRecurringInvoiceAutomation,
  getDocumentApprovalTypes,
  setCompanyFeature,
  setDocumentApprovalTypes,
  finishInvoiceMail,
  reserveInvoiceMail,
  countDueRecurringInvoices,
  createInvoiceDraft,
  createRecurringInvoice,
  createRecurringInvoiceDraft,
  createRecurringInvoiceDrafts,
  describeAuditTargets,
  discardInvoiceDraft,
  getInvoiceDetail,
  getRecurringInvoiceDetail,
  issueInvoice,
  listDueRecurringInvoices,
  listInvoices,
  listRecurringInvoices,
  loadActionCenter,
  loadInvoiceDraftInput,
  loadRecurringInvoiceFormOptions,
  loadRecurringInvoiceHistory,
  newId,
  pauseRecurringInvoice,
  recordInvoicePayment,
  resumeRecurringInvoice,
  SettingsError,
  updateRecurringInvoice,
  type RecurringInvoiceInput,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "recurring-invoice-tester@example.com";
const options = { actor };
/** 第 66 期 (2066-04-01〜2067-03-31) is this file's own year. */
const TODAY: CalendarDate = "2066-07-26";

function settingsError(error: unknown) {
  expect(error).toBeInstanceOf(SettingsError);
  const { message, field } = error as SettingsError;
  return { message, field };
}

/**
 * 定期請求 (18-invoicing §14): the due dates, the drafts made on them (once per month, also when two
 * requests race, a discarded draft included), the pause, the start and end dates, `{対象月}`, the
 * home's やること and the audit log, in a fiscal year of its own (第 66 期).
 */
describe.skipIf(!hasTestDatabase)("recurring invoices (定期請求)", () => {
  let prisma: PrismaClient;
  let partnerId: string;

  beforeAll(async () => {
    prisma = testPrisma();
    await createFiscalYear(prisma, { no: 66, startDate: "2066-04-01", endDate: "2067-03-31" });
    partnerId = (
      await prisma.partner.create({
        data: { id: newId(), name: "架空顧問合同会社", kind: "customer" },
      })
    ).id;
  });

  afterAll(async () => {
    // Nothing of this file stays due for the other files' やること.
    await prisma?.recurringInvoice.updateMany({ data: { isActive: false } });
  });

  const input = (overrides: Partial<RecurringInvoiceInput> = {}): RecurringInvoiceInput => ({
    name: "顧問料 架空顧問",
    partnerId,
    title: "顧問料（{対象月}分）",
    pricesIncludeTax: false,
    note: "",
    revenueAccountId: "",
    segmentId: "",
    lines: [
      {
        name: "顧問料 {対象月}",
        quantity: "1",
        unit: "月",
        unitPrice: "50,000",
        taxCategoryCode: "sales_10",
      },
    ],
    frequency: "monthly",
    issueDay: "25",
    targetMonthOffset: "0",
    dueMonths: "1",
    dueDay: "31",
    startDate: "2066-05-01",
    endDate: "",
    ...overrides,
  });

  const dueOf = async (recurringInvoiceId: string) =>
    (await listDueRecurringInvoices(prisma, { today: TODAY }))
      .filter((row) => row.recurringInvoiceId === recurringInvoiceId)
      .map((row) => row.date);

  it("makes a draft on a due date with {対象月} written in, and nothing in the ledger", async () => {
    const recurring = await createRecurringInvoice(prisma, input(), options);
    // today − 92 = 2066-04-25 < date ≤ 2066-07-26, from the start date 2066-05-01.
    expect(await dueOf(recurring.id)).toEqual(["2066-05-25", "2066-06-25", "2066-07-25"]);
    const [row] = (await listDueRecurringInvoices(prisma, { today: TODAY })).filter(
      (item) => item.recurringInvoiceId === recurring.id,
    );
    expect(row).toMatchObject({
      key: `${recurring.id}:2066-05`,
      name: "顧問料 架空顧問",
      partnerName: "架空顧問合同会社",
      month: "2066-05",
      title: "顧問料（2066年5月分）",
      total: 55_000n,
    });

    const entries = await prisma.journalEntry.count();
    const made = await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: recurring.id, month: "2066-07" },
      { ...options, today: TODAY },
    );
    expect(made).toMatchObject({ recurringInvoiceId: recurring.id, month: "2066-07" });
    expect(made.name).toBe("顧問料 架空顧問");
    expect(made.invoice).toMatchObject({
      docType: "invoice",
      status: "draft",
      issueDate: "2066-07-25",
      dueDate: "2066-08-31",
      total: 55_000n,
      journalEntryId: null,
    });
    expect(await prisma.journalEntry.count()).toBe(entries);
    const stored = await prisma.invoice.findUniqueOrThrow({ where: { id: made.invoice.id } });
    expect(stored.title).toBe("顧問料（2066年7月分）");
    expect(stored.lines).toMatchObject([{ name: "顧問料 2066年7月", date: null, amount: "50000" }]);
    expect(stored).toMatchObject({ recurringInvoiceId: recurring.id, recurringMonth: "2066-07" });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { entity: "invoice", entityId: made.invoice.id, action: "invoice.create" },
    });
    expect(audit.after).toMatchObject({
      recurringInvoiceId: recurring.id,
      recurringMonth: "2066-07",
    });

    // The month is 作成済み: it leaves the due dates; the detail and the list point back.
    expect(await dueOf(recurring.id)).toEqual(["2066-05-25", "2066-06-25"]);
    const detail = await getInvoiceDetail(prisma, made.invoice.id, { today: TODAY });
    expect(detail?.recurring).toEqual({
      id: recurring.id,
      name: "顧問料 架空顧問",
      month: "2066-07",
      monthLabel: "2066年7月",
    });
    const page = await listInvoices(prisma, { status: "draft", partner: partnerId }, 1, {
      today: TODAY,
    });
    expect(page.rows.find((item) => item.id === made.invoice.id)?.recurring?.id).toBe(recurring.id);
  });

  it("never makes two invoices of a month: refused, and only one of two at once", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "保守 架空顧問", issueDay: "10" }),
      options,
    );
    const month = { recurringInvoiceId: recurring.id, month: "2066-06" };
    const [first, second] = await Promise.allSettled([
      createRecurringInvoiceDraft(prisma, month, { ...options, today: TODAY }),
      createRecurringInvoiceDraft(prisma, month, { ...options, today: TODAY }),
    ]);
    const outcomes = [first, second].map((result) => result?.status).sort();
    expect(outcomes).toEqual(["fulfilled", "rejected"]);
    const rejected = [first, second].find((result) => result?.status === "rejected");
    expect(settingsError((rejected as PromiseRejectedResult).reason).message).toMatch(
      /この月の請求書はすでに作成済みです/,
    );
    expect(
      await prisma.invoice.count({
        where: { recurringInvoiceId: recurring.id, recurringMonth: "2066-06" },
      }),
    ).toBe(1);

    // Asked again later: refused, naming the invoice of the month.
    expect(
      settingsError(
        await rejectionOf(createRecurringInvoiceDraft(prisma, month, { ...options, today: TODAY })),
      ),
    ).toEqual({ message: "この月の請求書はすでに作成済みです（下書き）", field: "month" });

    // The partial unique index is the last guard, under the application.
    const made = await prisma.invoice.findFirstOrThrow({
      where: { recurringInvoiceId: recurring.id, recurringMonth: "2066-06" },
    });
    const twin = newId();
    await expect(
      prisma.$executeRaw`
        INSERT INTO "invoice" ("id", "doc_type", "number", "partner_id", "issue_date", "lines",
          "subtotal_by_rate", "tax_by_rate", "total", "status", "recurring_invoice_id",
          "recurring_month", "updated_at")
        SELECT ${twin}, "doc_type", ${`INV-draft-${twin}`}, "partner_id", "issue_date", "lines",
          "subtotal_by_rate", "tax_by_rate", "total", "status", "recurring_invoice_id",
          "recurring_month", now()
        FROM "invoice" WHERE "id" = ${made.id}`,
    ).rejects.toThrow(/Raw query failed\. Code: `23505`[\s\S]*invoice_recurring_month_key/);
    // Rows without a recurring invoice are not constrained, and the pair is set together.
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "recurring_month" = NULL WHERE "id" = ${made.id}`,
    ).rejects.toThrow(/invoice_recurring_pair/);
  });

  it("does not make a discarded or voided month again", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "記帳代行 架空顧問", issueDay: "31" }),
      options,
    );
    const made = await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: recurring.id, month: "2066-06" },
      { ...options, today: TODAY },
    );
    expect(made.invoice.issueDate).toBe("2066-06-30");
    await discardInvoiceDraft(prisma, made.invoice.id, options);
    expect(await dueOf(recurring.id)).toEqual(["2066-05-31"]);
    expect(
      settingsError(
        await rejectionOf(
          createRecurringInvoiceDraft(
            prisma,
            { recurringInvoiceId: recurring.id, month: "2066-06" },
            { ...options, today: TODAY },
          ),
        ),
      ).message,
    ).toBe("この月の請求書はすでに作成済みです（破棄した下書き）");

    // Made again by copying: the copy is not tied to the recurring invoice (§14.2).
    const source = await loadInvoiceDraftInput(prisma, made.invoice.id);
    if (!source) throw new Error("no source");
    const copy = await createInvoiceDraft(prisma, source.values, options);
    expect(
      await prisma.invoice.findUniqueOrThrow({
        where: { id: copy.id },
        select: { recurringInvoiceId: true, recurringMonth: true },
      }),
    ).toEqual({ recurringInvoiceId: null, recurringMonth: null });
  });

  it("keeps the pair after the issue (the body trigger) and never deletes a recurring invoice", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "監査 架空顧問", issueDay: "1", startDate: "2066-07-01" }),
      options,
    );
    const made = await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: recurring.id, month: "2066-07" },
      { ...options, today: TODAY },
    );
    // A draft's columns are free (§1); the issued invoice's are not.
    await prisma.$executeRaw`UPDATE "invoice" SET "recurring_month" = '2066-08' WHERE "id" = ${made.invoice.id}`;
    await prisma.$executeRaw`UPDATE "invoice" SET "recurring_month" = '2066-07' WHERE "id" = ${made.invoice.id}`;
    await issueInvoice(prisma, made.invoice.id, options);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "recurring_month" = '2066-08' WHERE "id" = ${made.invoice.id}`,
    ).rejects.toThrow(/its body is immutable/);
    await expect(
      prisma.$executeRaw`UPDATE "invoice" SET "recurring_invoice_id" = NULL, "recurring_month" = NULL WHERE "id" = ${made.invoice.id}`,
    ).rejects.toThrow(/its body is immutable/);

    await expect(
      prisma.$executeRaw`DELETE FROM "recurring_invoice" WHERE "id" = ${recurring.id}`,
    ).rejects.toThrow(/recurring_invoice .* cannot be deleted/);
    await expect(prisma.$executeRawUnsafe(`TRUNCATE "recurring_invoice" CASCADE`)).rejects.toThrow(
      /ledger guard: TRUNCATE on/,
    );
    await expect(
      prisma.$executeRaw`UPDATE "recurring_invoice" SET "due_months" = 4 WHERE "id" = ${recurring.id}`,
    ).rejects.toThrow(/recurring_invoice_due_months_range/);
    await expect(
      prisma.$executeRaw`UPDATE "recurring_invoice" SET "due_months" = 1, "due_day" = 0 WHERE "id" = ${recurring.id}`,
    ).rejects.toThrow(/recurring_invoice_due_day_range/);
  });

  it("follows the pause, the start date and the end date", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "保管 架空顧問", issueDay: "20", startDate: "2066-06-01" }),
      options,
    );
    expect(await dueOf(recurring.id)).toEqual(["2066-06-20", "2066-07-20"]);
    // Before the start date: not a due date.
    expect(
      settingsError(
        await rejectionOf(
          createRecurringInvoiceDraft(
            prisma,
            { recurringInvoiceId: recurring.id, month: "2066-05" },
            { ...options, today: TODAY },
          ),
        ),
      ),
    ).toEqual({ message: "この月は予定日ではありません", field: "month" });
    // Not come yet, or older than 92 days: neither.
    for (const [month, today] of [
      ["2066-08", TODAY],
      ["2066-06", "2066-09-20"],
    ] as const) {
      expect(
        settingsError(
          await rejectionOf(
            createRecurringInvoiceDraft(
              prisma,
              { recurringInvoiceId: recurring.id, month },
              { ...options, today },
            ),
          ),
        ).message,
      ).toBe("この月は予定日ではありません");
    }

    await pauseRecurringInvoice(prisma, recurring.id, options);
    expect(await dueOf(recurring.id)).toEqual([]);
    expect(
      settingsError(
        await rejectionOf(
          createRecurringInvoiceDraft(
            prisma,
            { recurringInvoiceId: recurring.id, month: "2066-07" },
            { ...options, today: TODAY },
          ),
        ),
      ).message,
    ).toBe("この定期請求は停止しています");
    expect(
      settingsError(await rejectionOf(pauseRecurringInvoice(prisma, recurring.id, options)))
        .message,
    ).toMatch(/すでに停止しています/);
    await resumeRecurringInvoice(prisma, recurring.id, options);
    expect(await dueOf(recurring.id)).toEqual(["2066-06-20", "2066-07-20"]);

    // The end date (inclusive) stops it; editing never changes the drafts already made.
    const made = await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: recurring.id, month: "2066-06" },
      { ...options, today: TODAY },
    );
    await updateRecurringInvoice(
      prisma,
      recurring.id,
      input({
        name: "保管 架空顧問",
        issueDay: "20",
        startDate: "2066-06-01",
        endDate: "2066-06-30",
        title: "保管料",
      }),
      options,
    );
    expect(await dueOf(recurring.id)).toEqual([]);
    expect(
      settingsError(
        await rejectionOf(
          createRecurringInvoiceDraft(
            prisma,
            { recurringInvoiceId: recurring.id, month: "2066-07" },
            { ...options, today: TODAY },
          ),
        ),
      ).message,
    ).toBe("この月は予定日ではありません");
    const kept = await prisma.invoice.findUniqueOrThrow({ where: { id: made.invoice.id } });
    expect(kept.title).toBe("顧問料（2066年6月分）");
  });

  it("writes the target month with its offset (前月分 / 翌月分) and the due rule", async () => {
    const previous = await createRecurringInvoice(
      prisma,
      input({ name: "前月分 架空顧問", targetMonthOffset: "-1", dueMonths: "0", dueDay: "31" }),
      options,
    );
    const made = await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: previous.id, month: "2066-07" },
      { ...options, today: TODAY },
    );
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: made.invoice.id } });
    expect(row.title).toBe("顧問料（2066年6月分）");
    expect(made.invoice.dueDate).toBe("2066-07-31");

    const next = await createRecurringInvoice(
      prisma,
      input({ name: "翌月分 架空顧問", targetMonthOffset: "1", dueMonths: "2", dueDay: "10" }),
      options,
    );
    const ahead = await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: next.id, month: "2066-07" },
      { ...options, today: TODAY },
    );
    const aheadRow = await prisma.invoice.findUniqueOrThrow({ where: { id: ahead.invoice.id } });
    expect(aheadRow.title).toBe("顧問料（2066年8月分）");
    expect(ahead.invoice.dueDate).toBe("2066-09-10");
  });

  it("validates the template and the rule", async () => {
    const zod = async (value: RecurringInvoiceInput) => {
      const error = await rejectionOf(createRecurringInvoice(prisma, value, options));
      expect(error).toBeInstanceOf(ZodError);
      return (error as ZodError).issues.map(({ path, message }) => ({ path, message }));
    };
    expect(await zod(input({ dueMonths: "0", dueDay: "10" }))).toContainEqual({
      path: ["dueDay"],
      message:
        "支払期限が発行日より前になります。当月にするときは、発行日の日以後の日にしてください",
    });
    expect(await zod(input({ endDate: "2066-04-30" }))).toContainEqual({
      path: ["endDate"],
      message: "終了日は開始日以後にしてください",
    });
    expect(await zod(input({ issueDay: "32" }))).toContainEqual({
      path: ["issueDay"],
      message: "発行日は 1〜31 にしてください",
    });
    expect(await zod(input({ targetMonthOffset: "2" }))).toContainEqual({
      path: ["targetMonthOffset"],
      message: "対象月は 前月分・当月分・翌月分 から選んでください",
    });
    const inactive = await prisma.partner.create({
      data: { id: newId(), name: "架空休眠合同会社", kind: "customer", isActive: false },
    });
    expect(
      settingsError(
        await rejectionOf(
          createRecurringInvoice(prisma, input({ partnerId: inactive.id }), options),
        ),
      ).field,
    ).toBe("partnerId");
  });

  it("makes several drafts, one transaction each, reporting the rejected ones", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "まとめて 架空顧問", issueDay: "15" }),
      options,
    );
    const before = await countDueRecurringInvoices(prisma, { today: TODAY });
    const result = await createRecurringInvoiceDrafts(
      prisma,
      {
        items: [
          { recurringInvoiceId: recurring.id, month: "2066-05" },
          { recurringInvoiceId: recurring.id, month: "2066-08" },
          { recurringInvoiceId: recurring.id, month: "2066-06" },
        ],
      },
      { ...options, today: TODAY },
    );
    expect(result).toMatchObject({ created: 2, failed: 1 });
    expect(result.items.map((item) => item.ok)).toEqual([true, false, true]);
    expect(result.items[1]).toMatchObject({
      month: "2066-08",
      message: "この月は予定日ではありません",
    });
    expect(await countDueRecurringInvoices(prisma, { today: TODAY })).toBe(before - 2);
  });

  it("lists one sales action per due recurring invoice occurrence", async () => {
    const count = await countDueRecurringInvoices(prisma, { today: TODAY });
    expect(count).toBeGreaterThan(0);
    const { items } = await loadActionCenter(prisma, TODAY);
    const recurring = items.filter((item) => item.key.startsWith("recurring-invoice:"));
    expect(recurring).toHaveLength(count);
    expect(
      recurring.every(
        (item) => item.category === "sales" && item.href === "/sales/invoices/recurring/due",
      ),
    ).toBe(true);
    const early = await loadActionCenter(prisma, "2066-01-10");
    expect(early.items.some((item) => item.key.startsWith("recurring-invoice:"))).toBe(false);
  });

  it("lists, details and fills the form from an invoice", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "一覧 架空顧問", issueDay: "28" }),
      options,
    );
    await createRecurringInvoiceDraft(
      prisma,
      { recurringInvoiceId: recurring.id, month: "2066-06" },
      { ...options, today: TODAY },
    );
    const list = await listRecurringInvoices(prisma, { today: TODAY });
    const row = list.rows.find((item) => item.id === recurring.id);
    expect(row).toMatchObject({
      name: "一覧 架空顧問",
      partnerName: "架空顧問合同会社",
      scheduleLabel: "毎月 28 日",
      total: 55_000n,
      nextDate: "2066-07-28",
      dueCount: 1,
      isActive: true,
    });
    expect(list.activeCount).toBeGreaterThan(0);
    expect(list.next?.date).toBeDefined();

    const detail = await getRecurringInvoiceDetail(prisma, recurring.id, { today: TODAY });
    expect(detail).toMatchObject({
      scheduleLabel: "毎月 28 日",
      dueRuleLabel: "翌月末",
      targetMonthLabel: "当月分",
      nextDates: ["2066-07-28", "2066-08-28", "2066-09-28"],
      titlePreview: "顧問料（2066年7月分）",
      due: [{ date: "2066-05-28", month: "2066-05" }],
    });
    expect(detail?.totals?.total).toBe(55_000n);
    expect(detail?.lines[0]).toMatchObject({ name: "顧問料 {対象月}", amount: 50_000n });
    expect(detail?.invoices.map((invoice) => [invoice.month, invoice.status])).toEqual([
      ["2066-06", "draft"],
    ]);
    expect(await getRecurringInvoiceDetail(prisma, newId(), { today: TODAY })).toBeNull();

    // The form from an issued invoice: its body, its issue day and its due rule.
    const invoice = await createInvoiceDraft(
      prisma,
      {
        docType: "invoice",
        partnerId,
        title: "保守",
        issueDate: "2066-06-30",
        dueDate: "2066-07-31",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [
          {
            date: "2066-06-30",
            name: "保守 一式",
            quantity: "1",
            unit: "式",
            unitPrice: "30000",
            taxCategoryCode: "sales_10",
          },
        ],
      },
      options,
    );
    await issueInvoice(prisma, invoice.id, options);
    const form = await loadRecurringInvoiceFormOptions(prisma, { today: TODAY, from: invoice.id });
    expect(form?.source?.id).toBe(invoice.id);
    expect(form?.values).toMatchObject({
      name: "保守 架空顧問合同会社",
      partnerId,
      title: "保守",
      issueDay: "31",
      dueMonths: "1",
      dueDay: "31",
      startDate: TODAY,
      lines: [{ name: "保守 一式", quantity: "1", unit: "式", unitPrice: "30000" }],
    });
    expect(form?.options.partners.some((partner) => partner.id === partnerId)).toBe(true);
    const edit = await loadRecurringInvoiceFormOptions(prisma, { today: TODAY, id: recurring.id });
    expect(edit?.values).toMatchObject({ name: "一覧 架空顧問", issueDay: "28" });
    expect(await loadRecurringInvoiceFormOptions(prisma, { today: TODAY, id: newId() })).toBeNull();
  });

  it("logs the writes and names the recurring invoice in the audit log", async () => {
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "履歴 架空顧問" }),
      options,
    );
    // Saving the same template again changes nothing and logs nothing.
    await updateRecurringInvoice(prisma, recurring.id, input({ name: "履歴 架空顧問" }), options);
    await updateRecurringInvoice(
      prisma,
      recurring.id,
      input({ name: "履歴 架空顧問", issueDay: "26" }),
      options,
    );
    await pauseRecurringInvoice(prisma, recurring.id, options);
    await resumeRecurringInvoice(prisma, recurring.id, options);
    const history = await loadRecurringInvoiceHistory(prisma, recurring.id);
    expect(history.map((row) => row.action)).toEqual([
      "recurring_invoice.create",
      "recurring_invoice.update",
      "recurring_invoice.pause",
      "recurring_invoice.resume",
    ]);
    expect(history[1]?.before).toMatchObject({ issueDay: 25 });
    expect(history[1]?.after).toMatchObject({ issueDay: 26 });
    const names = await describeAuditTargets(prisma, [
      { entity: "recurring_invoice", entityId: recurring.id },
    ]);
    expect(names.get(`recurring_invoice:${recurring.id}`)).toBe("定期請求 履歴 架空顧問");
  });

  it("refuses a draft whose {対象月} would pass the invoice's limits", async () => {
    // 200 characters as saved; 「2066年7月」 makes the title 202.
    const title = `${"顧".repeat(195)}{対象月}`;
    const recurring = await createRecurringInvoice(
      prisma,
      input({ name: "長い件名 架空顧問", title }),
      options,
    );
    const month = { recurringInvoiceId: recurring.id, month: "2066-07" };
    expect(
      settingsError(
        await rejectionOf(createRecurringInvoiceDraft(prisma, month, { ...options, today: TODAY })),
      ),
    ).toEqual({
      message: "{対象月} を入れると件名が 200 文字を超えます。定期請求の件名を短くしてください",
      field: "month",
    });
    expect(await prisma.invoice.count({ where: { recurringInvoiceId: recurring.id } })).toBe(0);
    await pauseRecurringInvoice(prisma, recurring.id, options);
  });

  it("自動処理は予定日ごとに一度だけ進み、送付の失敗と結果不明を残す", async () => {
    const companyTypes = await getDocumentApprovalTypes(prisma);
    const email = "billing@example.com";
    const manager = await prisma.user.create({
      data: { id: newId(), email: "reviewer@example.com", role: "owner" },
    });
    const user = await prisma.user.create({
      data: { id: newId(), email: actor, role: "accountant", managerId: manager.id },
    });
    const customer = await prisma.partner.create({
      data: { id: newId(), name: "架空の送付先", kind: "customer", email },
    });
    const today = "2066-09-25";
    const settings = { actor, today, senderReady: true, confirmedEmail: email } as const;
    const schedule = (overrides: Partial<RecurringInvoiceInput>) =>
      input({
        partnerId: customer.id,
        automation: "send",
        startDate: "2066-08-01",
        endDate: today,
        ...overrides,
      });
    const create = (overrides: Partial<RecurringInvoiceInput>) =>
      createRecurringInvoice(prisma, schedule(overrides), settings);
    const runOf = (id: string) =>
      prisma.recurringInvoiceRun.findFirstOrThrow({
        where: { recurringInvoiceId: id },
        include: { invoice: true },
      });
    try {
      await setDocumentApprovalTypes(prisma, [], actor);
      await expect(createRecurringInvoice(prisma, schedule({}), options)).rejects.toThrow("差出");
      await expect(create({ partnerId })).rejects.toThrow("メールアドレス");
      const sent = await create({ name: "架空送付" });
      const failed = await create({ name: "架空失敗" });
      const unknown = await create({ name: "架空結果不明" });
      const draft = await create({ automation: "draft" });
      const issued = await create({ automation: "issue" });
      const inactive = await create({ partnerId, automation: "issue" });
      await updateRecurringInvoice(
        prisma,
        draft.id,
        schedule({ automation: "draft", title: "翌月分" }),
        settings,
      );
      await prisma.partner.update({ where: { id: partnerId }, data: { isActive: false } });
      const attempts: string[] = [];
      const deliver = async (id: string, key: string, send: boolean) => {
        if (!send) return null;
        attempts.push(id);
        const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id } });
        expect(
          await reserveInvoiceMail(
            prisma,
            id,
            { key, pdfDocumentId: null, review: { mode: "unsent" } },
            { actor: "system" },
          ),
        ).toBe("reserved");
        if (invoice.recurringInvoiceId === failed.id) {
          await finishInvoiceMail(
            prisma,
            id,
            key,
            { status: "failed", error: "smtp_rejected" },
            options,
          );
          return "メールの送付に失敗しました";
        }
        if (invoice.recurringInvoiceId === unknown.id) {
          await finishInvoiceMail(
            prisma,
            id,
            key,
            { status: "uncertain", error: "smtp_unknown" },
            options,
          );
          return "送付結果を確認してください";
        }
        await finishInvoiceMail(
          prisma,
          id,
          key,
          { status: "succeeded", sentTo: email, subject: "請求書" },
          options,
        );
        return null;
      };
      await Promise.all([
        runRecurringInvoiceAutomation(prisma, today, deliver),
        runRecurringInvoiceAutomation(prisma, today, deliver),
      ]);
      await runRecurringInvoiceAutomation(prisma, "2066-09-26", deliver);
      expect(attempts).toHaveLength(3);
      expect(
        (await listDueRecurringInvoices(prisma, { today }))
          .filter((item) => item.recurringInvoiceId === sent.id)
          .map((item) => item.date),
      ).toEqual(["2066-08-25"]);
      expect(await runOf(sent.id)).toMatchObject({ stage: "sent", invoice: { status: "sent" } });
      expect(await runOf(failed.id)).toMatchObject({
        stage: "issued",
        invoice: { mailAttemptStatus: "failed" },
      });
      expect(await runOf(unknown.id)).toMatchObject({
        stage: "issued",
        invoice: { mailAttemptStatus: "uncertain" },
      });
      expect(await runOf(issued.id)).toMatchObject({
        stage: "issued",
        invoice: { status: "issued" },
      });
      expect(await runOf(draft.id)).toMatchObject({
        stage: "draft",
        invoice: { title: "翌月分" },
      });
      // The draft could not be made: a person makes it from the list, with the reason.
      const refused = await runOf(inactive.id);
      expect(refused).toMatchObject({ stage: "pending", invoiceId: null });
      expect(refused.reason).toBeTruthy();
      expect(
        (await listDueRecurringInvoices(prisma, { today })).filter(
          (item) => item.recurringInvoiceId === inactive.id && item.date === today,
        ),
      ).toMatchObject([{ reason: refused.reason }]);
      expect(await prisma.invoice.count({ where: { recurringInvoiceId: sent.id } })).toBe(1);
      expect(
        await prisma.auditLog.findFirst({
          where: { entityId: sent.id, actor: "system", action: "recurring_invoice.automation" },
        }),
      ).toMatchObject({ after: { configuredBy: actor } });
      const actions = await loadActionCenter(prisma, today);
      const unknownRun = await runOf(unknown.id);
      expect(
        actions.items.filter(
          (row) =>
            row.key === `recurring-invoice-run:${unknownRun.id}` ||
            row.key === `invoice:${unknownRun.invoiceId}`,
        ),
      ).toMatchObject([{ status: "自動の請求を確認", detail: unknownRun.reason }]);
      // Paid in full, the mail's result is still to be confirmed.
      const wallet = await prisma.wallet.findFirstOrThrow({
        where: { kind: "bank", isActive: true },
      });
      await recordInvoicePayment(
        prisma,
        unknownRun.invoiceId!,
        {
          paidOn: today,
          walletId: wallet.id,
          amount: unknownRun.invoice!.total.toString(),
          fee: "0",
          walletTransactionId: "",
        },
        options,
      );
      expect((await runOf(unknown.id)).invoice).toMatchObject({ status: "paid" });
      expect(
        (await loadActionCenter(prisma, today)).items.filter((row) =>
          row.key.endsWith(unknownRun.id),
        ),
      ).toMatchObject([{ status: "自動の請求を確認", detail: unknownRun.reason }]);
      await setDocumentApprovalTypes(prisma, ["invoice"], actor);
      const approval = await createRecurringInvoice(
        prisma,
        schedule({ startDate: "2066-10-01", endDate: "2066-10-25" }),
        settings,
      );
      await runRecurringInvoiceAutomation(prisma, "2066-10-25", deliver);
      const request = await runOf(approval.id);
      expect(request).toMatchObject({ stage: "approval", invoice: { status: "draft" } });
      expect(
        await prisma.documentIssueApproval.findUnique({ where: { invoiceId: request.invoiceId! } }),
      ).toMatchObject({ status: "pending", requestedById: user.id });
      expect(attempts).toHaveLength(3);
      const closed = await createRecurringInvoice(
        prisma,
        schedule({ automation: "issue", startDate: "2066-11-01", endDate: "2066-11-25" }),
        settings,
      );
      const outside = await createRecurringInvoice(
        prisma,
        schedule({ automation: "issue", startDate: "2989-04-01", endDate: "2989-04-25" }),
        settings,
      );
      await prisma.fiscalYear.updateMany({
        where: { no: 66 },
        data: { lockedThrough: new Date("2066-11-30") },
      });
      await runRecurringInvoiceAutomation(prisma, "2066-11-25", deliver);
      await runRecurringInvoiceAutomation(prisma, "2989-04-25", deliver);
      expect(await runOf(closed.id)).toMatchObject({
        stage: "draft",
      });
      expect((await runOf(closed.id)).reason).toContain("締め");
      expect(await runOf(outside.id)).toMatchObject({
        stage: "draft",
      });
      expect((await runOf(outside.id)).reason).toContain("会計期間");
    } finally {
      await setDocumentApprovalTypes(prisma, companyTypes, actor);
      await prisma.partner.update({ where: { id: partnerId }, data: { isActive: true } });
      await prisma.user.updateMany({
        where: { id: { in: [manager.id, user.id] } },
        data: { isActive: false },
      });
    }
  });

  it("止めた予定日・古い予定日・機能のオフでは自動で作らず、手動の対象に残す", async () => {
    const today: CalendarDate = "2067-03-10";
    const settings = { actor, today };
    const create = (name: string, overrides: Partial<RecurringInvoiceInput> = {}) =>
      createRecurringInvoice(
        prisma,
        input({
          name,
          partnerId,
          automation: "draft",
          issueDay: "10",
          startDate: "2067-03-01",
          endDate: "2067-03-31",
          ...overrides,
        }),
        settings,
      );
    const made = (recurringInvoiceId: string) =>
      prisma.invoice.count({ where: { recurringInvoiceId } });
    const due = async (id: string, on: CalendarDate) =>
      (await listDueRecurringInvoices(prisma, { today: on })).filter(
        (item) => item.recurringInvoiceId === id,
      );
    const deliver = () => Promise.resolve(null);
    const stopped = await create("架空の停止");
    const waiting = await create("架空の待機");
    await updateRecurringInvoice(
      prisma,
      stopped.id,
      input({
        name: "架空の停止",
        partnerId,
        issueDay: "10",
        startDate: "2067-03-01",
        endDate: "2067-03-31",
      }),
      settings,
    );
    await setCompanyFeature(prisma, "invoicing", false, options);
    try {
      await runRecurringInvoiceAutomation(prisma, today, deliver);
      expect(await due(waiting.id, today)).toMatchObject([{ date: today, reason: null }]);
    } finally {
      await setCompanyFeature(prisma, "invoicing", true, options);
    }
    expect(await made(waiting.id)).toBe(0);
    expect(await due(waiting.id, today)).toEqual([]);

    // Later than 7 days the job leaves the date to a person.
    await runRecurringInvoiceAutomation(prisma, "2067-03-18", deliver);
    expect([await made(stopped.id), await made(waiting.id)]).toEqual([0, 0]);
    expect(await due(waiting.id, "2067-03-18")).toMatchObject([{ date: today, reason: null }]);
    expect(await due(stopped.id, today)).toMatchObject([{ date: today, reason: null }]);

    await runRecurringInvoiceAutomation(prisma, "2067-03-17", deliver);
    expect([await made(stopped.id), await made(waiting.id)]).toEqual([0, 1]);
  });

  it("途中で落ちた自動処理は、設定を確かめてから続け、二重に送らない", async () => {
    const email = "interrupted@example.com";
    const today: CalendarDate = "2067-02-10";
    const settings = { actor, today, senderReady: true, confirmedEmail: email } as const;
    const companyTypes = await getDocumentApprovalTypes(prisma);
    await prisma.user.upsert({
      where: { email: actor },
      create: { id: newId(), email: actor, role: "accountant" },
      update: { isActive: true },
    });
    const customer = await prisma.partner.create({
      data: { id: newId(), name: "架空の中断先", kind: "customer", email },
    });
    const schedule = (name: string) =>
      input({
        name,
        partnerId: customer.id,
        automation: "send",
        issueDay: "10",
        startDate: "2067-02-01",
        endDate: "2067-02-28",
      });
    const create = (name: string) => createRecurringInvoice(prisma, schedule(name), settings);
    const runOf = (recurringInvoiceId: string) =>
      prisma.recurringInvoiceRun.findFirstOrThrow({ where: { recurringInvoiceId } });
    /** As the job left it when it stopped at `stage`, `minutes` ago. */
    const interrupt = async (id: string, stage: "issued" | "sending", minutes = 0) =>
      prisma.recurringInvoiceRun.update({
        where: { id: (await runOf(id)).id },
        data: { stage, updatedAt: new Date(Date.now() - minutes * 60_000) },
      });
    const sent: string[] = [];
    const deliver = (invoiceId: string, _key: string, send: boolean) => {
      if (send) sent.push(invoiceId);
      return Promise.resolve(null);
    };
    try {
      await setDocumentApprovalTypes(prisma, [], actor);
      const resumed = await create("架空の再開");
      const paused = await create("架空の停止後");
      const late = await create("架空の期限後");
      const unknown = await create("架空の送付中");
      await runRecurringInvoiceAutomation(prisma, today, deliver);
      expect(sent).toHaveLength(4);
      sent.length = 0;

      await interrupt(resumed.id, "issued");
      await interrupt(paused.id, "issued");
      await interrupt(unknown.id, "sending", 30);
      await pauseRecurringInvoice(prisma, paused.id, options);
      await runRecurringInvoiceAutomation(prisma, today, deliver);
      expect(sent).toEqual([(await runOf(resumed.id)).invoiceId]);
      expect(await runOf(resumed.id)).toMatchObject({ stage: "sent", reason: null });
      const stopped = await runOf(paused.id);
      expect(stopped).toMatchObject({ stage: "issued" });
      expect(stopped.reason).toContain("自動では送付していません");
      expect(await runOf(unknown.id)).toMatchObject({
        stage: "issued",
        reason: "メールの送付結果を確認してください",
      });

      await interrupt(late.id, "issued");
      await runRecurringInvoiceAutomation(prisma, "2067-02-18", deliver);
      expect((await runOf(late.id)).reason).toContain("自動では送付していません");
      expect(sent).toHaveLength(1);

      // Turned off while the job is on its way: the rest waits.
      const first = await create("架空のオフ前");
      const second = await create("架空のオフ後");
      sent.length = 0;
      try {
        await runRecurringInvoiceAutomation(prisma, today, async (invoiceId, _key, send) => {
          if (!send) return null;
          sent.push(invoiceId);
          await setCompanyFeature(prisma, "invoicing", false, options);
          return null;
        });
        expect(sent).toHaveLength(1);
        expect(
          await prisma.invoice.count({
            where: { recurringInvoiceId: { in: [first.id, second.id] } },
          }),
        ).toBe(1);
      } finally {
        await setCompanyFeature(prisma, "invoicing", true, options);
      }
    } finally {
      await setDocumentApprovalTypes(prisma, companyTypes, actor);
      await prisma.recurringInvoice.updateMany({
        where: { partnerId: customer.id },
        data: { isActive: false },
      });
      await prisma.user.updateMany({ where: { email: actor }, data: { isActive: false } });
    }
  });
});
