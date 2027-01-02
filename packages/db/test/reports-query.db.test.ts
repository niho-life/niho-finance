import { randomBytes } from "node:crypto";
import {
  buildBackupFiles,
  buildCashReport,
  buildTrialBalance,
  resolveReportPeriod,
} from "@niho-finance/reports";
import type { Prisma, PrismaClient } from "../src/prisma";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CALENDAR_RULES,
  createInvoiceDraft,
  issueInvoice,
  listRecentExports,
  loadActionCenter,
  loadBackupSource,
  loadCashPosition,
  loadDocumentsForArchive,
  loadReportSource,
  loadTrialBalance,
  loadWalletStatus,
  loadReceiptPending,
  newId,
  recordExport,
  registerDocument,
  toDbDate,
  TRANSACTION_OPTIONS,
  type InvoiceDraftInput,
} from "../src";
import { SEED_FISCAL_YEAR } from "../src/seed";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const ROLLBACK = new Error("rolled back on purpose");

/**
 * Runs `fn` in a transaction that is always rolled back: 「やること」 needs a book without any
 * unpaid claim or draft invoice, which the other files sharing the database leave behind.
 */
async function rolledBack(
  client: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  try {
    await client.$transaction(async (tx) => {
      await fn(tx);
      throw ROLLBACK;
    }, TRANSACTION_OPTIONS);
  } catch (error) {
    if (error !== ROLLBACK) throw error;
    return;
  }
  throw new Error("the transaction was expected to roll back");
}

describe.skipIf(!hasTestDatabase)("reports queries (seeded book)", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = testPrisma();
  });

  it("loads the whole book and agrees with the ledger's trial balance and cash", async () => {
    const source = await loadReportSource(prisma);
    expect(source.company.name).toBe("架空商会株式会社");
    // Other test files add fiscal years and wallets to the shared test database.
    const yearNos = source.fiscalYears.map((year) => year.no);
    expect(yearNos).toContain(SEED_FISCAL_YEAR.no);
    expect(yearNos).toEqual([...yearNos].sort((a, b) => a - b));
    expect(source.accounts.length).toBeGreaterThan(50);
    expect(source.wallets).toHaveLength(await prisma.wallet.count());
    const entryCount = await prisma.journalEntry.count();
    expect(source.entries).toHaveLength(entryCount);
    const voided = source.entries.find((entry) => entry.status === "voided");
    expect(voided).toBeDefined();
    expect(source.entries.some((entry) => entry.reversalOfId === voided?.id)).toBe(true);

    const period = resolveReportPeriod({}, source.fiscalYears, "2026-12-31");
    expect(period).not.toBeNull();
    const tb = buildTrialBalance(source, period!);
    expect(tb.check.ok).toBe(true);
    const ledgerTb = await loadTrialBalance(prisma, period!.fiscalYear.id);
    expect(tb.balanceSheet.totals.assets.balance).toBe(ledgerTb.totals.assets);
    expect(tb.balanceSheet.totals.liabilities.balance).toBe(ledgerTb.totals.liabilities);
    expect(tb.balanceSheet.netIncome).toBe(ledgerTb.totals.netIncome);

    const cash = buildCashReport(source, period!);
    const position = await loadCashPosition(prisma, period!.to);
    expect(cash.total).toBe(position.total);
    for (const wallet of position.wallets) {
      expect(cash.wallets.find((row) => row.walletId === wallet.id)?.balance).toBe(wallet.balance);
    }
  });

  it("counts pending payment lines on both inclusive dates only", async () => {
    await rolledBack(prisma, async (tx) => {
      const wallet = await tx.wallet.findFirstOrThrow({
        where: { kind: "stripe", isActive: true },
      });
      const range = { from: "2027-01-01", to: "2027-01-31" } as const;
      const before = await loadReceiptPending(tx, range);
      for (const date of ["2026-12-31", range.from, range.to, "2027-02-01"] as const) {
        await tx.walletTransaction.create({
          data: {
            id: newId(),
            walletId: wallet.id,
            txnDate: toDbDate(date),
            descriptionRaw: "架空決済",
            amount: 100n,
            externalId: newId(),
          },
        });
      }
      const count = before.find((r) => r.walletId === wallet.id)?.pendingCount ?? 0;
      expect(await loadReceiptPending(tx, range)).toContainEqual({
        walletId: wallet.id,
        pendingCount: count + 2,
      });
    });
  });

  it("describes the wallets' statements", async () => {
    const status = await loadWalletStatus(prisma, { through: "2027-03-31" });
    const active = await prisma.wallet.count({ where: { isActive: true } });
    expect(status).toHaveLength(active);
    for (const row of status) {
      const pending = await prisma.walletTransaction.count({
        where: { cancelledAt: null, walletId: row.walletId, status: "pending" },
      });
      expect(row.pendingCount).toBe(pending);
      // Through the same date as the status (other test files add lines in later years).
      const last = await prisma.walletTransaction.findFirst({
        where: {
          cancelledAt: null,
          walletId: row.walletId,
          balanceAfter: { not: null },
          txnDate: { lte: toDbDate("2027-03-31") },
        },
        orderBy: [{ txnDate: "desc" }, { createdAt: "desc" }],
      });
      expect(row.lastStatement?.balanceAfter ?? null).toBe(last?.balanceAfter ?? null);
    }
  });

  it("sorts overdue deadlines first and summarizes the same rows", async () => {
    await rolledBack(prisma, async (tx) => {
      const calendarId = newId();
      await tx.calendarItem.create({
        data: {
          id: calendarId,
          fiscalYearId: null,
          ruleKey: "test.reports-query.overdue-deadline",
          kind: "filing",
          title: "架空の申告期限",
          dueDate: toDbDate("2026-12-14"),
        },
      });
      const far = await loadActionCenter(tx, "2026-12-15");
      expect(far.items).toContainEqual(
        expect.objectContaining({
          category: "deadline",
          calendarId,
          title: "架空の申告期限",
          href: `/closing?tab=deadlines#deadline-${calendarId}`,
        }),
      );
      expect(far.total).toBe(far.items.length);
      expect(Object.values(far.counts).reduce((sum, count) => sum + count, 0)).toBe(far.total);
      expect(far.urgent).toEqual(far.items.slice(0, 3));
    });
    const taxReturn = CALENDAR_RULES.find((rule) => rule.key === "annual.tax-return")?.title;
    const near = await loadActionCenter(prisma, "2027-05-28");
    expect(near.items.find((row) => row.dueDate === "2027-05-31")).toMatchObject({
      category: "deadline",
      title: taxReturn,
      href: "/closing?tab=year-end&year=1#filing-procedure",
      label: "申告を開く",
    });
    const late = await loadActionCenter(prisma, "2027-06-02");
    const dueDates = late.items.flatMap((row) => row.dueDate ?? []);
    expect(dueDates).toContain("2027-05-31");
    expect(dueDates).toEqual([...dueDates].sort());
  });

  it("uses one row for a unique matching statement and receipt without linking or posting", async () => {
    await rolledBack(prisma, async (tx) => {
      const today = "2026-12-15";
      const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "bank" } });
      const before = await loadActionCenter(tx, today);
      const journalCount = await tx.journalEntry.count();
      const line = await tx.walletTransaction.create({
        data: {
          id: newId(),
          walletId: wallet.id,
          txnDate: toDbDate("2026-12-12"),
          descriptionRaw: "サンプル購入",
          counterpartyRaw: "架空 Ａ商店",
          amount: -72_831n,
          externalId: newId(),
        },
      });
      const { document } = await registerDocument(
        tx,
        {
          storageKey: `documents/2026/12/${newId()}.pdf`,
          sha256: randomBytes(32).toString("hex"),
          mime: "application/pdf",
          byteSize: 123,
          originalName: "架空レシート.pdf",
          source: "upload",
          kind: "receipt",
          txnDate: today,
          amount: "72831",
          partnerName: "架空 A商店",
        },
        { actor: "action-center-tester@example.com" },
      );

      const center = await loadActionCenter(tx, today);
      expect(center.total).toBe(before.total + 1);
      expect(center.counts.record).toBe(before.counts.record + 1);
      expect(center.items.find((row) => row.documentId === document.id)).toMatchObject({
        key: `statement:${line.id}`,
        status: "領収書と明細がそろっています",
        evidence: [{ samePartner: true, days: 3 }],
      });
      expect(await tx.documentLink.count({ where: { documentId: document.id } })).toBe(0);
      expect(await tx.journalEntry.count()).toBe(journalCount);
    });
  });

  it("labels first ATM and card repayments as transfer candidates without inflating action work", async () => {
    await rolledBack(prisma, async (tx) => {
      const today = "2026-12-15";
      const [bank, cash, card] = await Promise.all([
        tx.wallet.findFirstOrThrow({ where: { kind: "bank", isActive: true } }),
        tx.wallet.findFirstOrThrow({ where: { kind: "cash", isActive: true } }),
        tx.wallet.findFirstOrThrow({ where: { kind: "card", isActive: true } }),
      ]);
      const before = await loadActionCenter(tx, today);
      const line = async (walletId: string, descriptionRaw: string, amount: bigint) =>
        tx.walletTransaction.create({
          data: {
            id: newId(),
            walletId,
            txnDate: toDbDate(today),
            descriptionRaw,
            amount,
            externalId: newId(),
          },
        });
      const atm = await line(bank.id, "初回 ATM 引出", -88_881n);
      const debit = await line(bank.id, "初回 クレジットカード引落", -77_771n);

      const after = await loadActionCenter(tx, today);
      expect(after.total).toBe(before.total + 2);
      expect(after.counts.record).toBe(before.counts.record + 2);
      expect(after.items.find((item) => item.statementId === atm.id)).toMatchObject({
        status: "振替候補",
        evidence: [],
      });
      expect(after.items.find((item) => item.statementId === debit.id)).toMatchObject({
        status: "振替候補",
        evidence: [],
      });
      expect(cash.kind).toBe("cash");
      expect(card.kind).toBe("card");
    });
  });

  it("labels customer document drafts and treats quote validity separately from payment deadlines", async () => {
    const today = "2026-12-15";
    const actor = "home-todo-tester@example.com";

    await rolledBack(prisma, async (tx) => {
      // Set aside the drafts of the other files (state columns only, as the guards allow).
      const setAside = {
        status: "void" as const,
        voidedAt: new Date(),
        voidReason: "テストで外す",
      };
      await tx.invoice.updateMany({ where: { status: "draft" }, data: setAside });
      const none = (await loadActionCenter(tx, today)).items;
      expect(none.some((row) => row.status === "下書き")).toBe(false);

      // A year of its own (after every other file's years); everything here is rolled back.
      await createFiscalYear(tx, {
        no: 250,
        startDate: "2110-04-01",
        endDate: "2111-03-31",
        tax: { consumptionTax: "general", accountingMethod: "tax_inclusive" },
      });
      const partner = await tx.partner.findFirstOrThrow({
        where: { name: "架空デザイン合同会社" },
      });
      const draft = (docType: InvoiceDraftInput["docType"]): InvoiceDraftInput => ({
        docType,
        partnerId: partner.id,
        title: "",
        issueDate: "2110-06-01",
        dueDate: "",
        pricesIncludeTax: false,
        note: "",
        revenueAccountId: "",
        segmentId: "",
        sourceInvoiceId: "",
        lines: [
          {
            date: "",
            name: "保守 一式",
            quantity: "1",
            unit: "式",
            unitPrice: "30,000",
            taxCategoryCode: "sales_10",
          },
        ],
      });
      for (const [docType, title] of [
        ["invoice", "請求書の下書き"],
        ["quote", "見積書の下書き"],
        ["delivery", "納品書の下書き"],
      ] as const) {
        const invoice = await createInvoiceDraft(tx, draft(docType), { actor });
        const { items } = await loadActionCenter(tx, today);
        expect(items.find((row) => row.key === `invoice:${invoice.id}`)).toMatchObject({
          category: "sales",
          salesDocumentType: docType,
          title,
          status: "下書き",
          label: "発行内容を確認",
        });
      }

      const quoteDraft = await createInvoiceDraft(
        tx,
        { ...draft("quote"), dueDate: "2110-06-20" },
        { actor },
      );
      const quote = await issueInvoice(tx, quoteDraft.id, { actor });
      const { items, urgent, counts } = await loadActionCenter(tx, "2110-06-21");
      expect(items.find((row) => row.key === `invoice:${quote.id}`)).toMatchObject({
        salesDocumentType: "quote",
        dueDate: null,
        status: "送付待ち",
        label: "送付を確認",
        convertToInvoiceHref: `/invoices/new?type=invoice&from=${quote.id}`,
      });
      expect(urgent).toEqual(items.slice(0, 3));
      expect(counts.sales).toBe(items.filter((row) => row.category === "sales").length);
    });
  });

  it("records exports in the audit log and lists the latest first", async () => {
    await recordExport(
      prisma,
      {
        kind: "freee",
        format: "csv",
        fiscalYearNo: 1,
        from: "2026-11-02",
        to: "2027-03-31",
        encoding: "utf8",
      },
      { actor: "tester@example.com" },
    );
    await recordExport(
      prisma,
      {
        kind: "trial-balance",
        format: "pdf",
        fiscalYearNo: 1,
        from: "2026-12-01",
        to: "2026-12-31",
        segment: "seg",
      },
      { actor: "tester@example.com" },
    );
    const rows = await listRecentExports(prisma, 5);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0]).toMatchObject({
      kind: "trial-balance",
      format: "pdf",
      segment: "seg",
      actor: "tester@example.com",
    });
    expect(rows[1]).toMatchObject({
      kind: "freee",
      format: "csv",
      encoding: "utf8",
      from: "2026-11-02",
    });
    const logged = await prisma.auditLog.findMany({ where: { action: "export.download" } });
    expect(logged.length).toBeGreaterThanOrEqual(2);
  });

  it("loads the backup source and builds the backup files", async () => {
    const archive = await loadDocumentsForArchive(prisma, { from: "2026-11-01", to: "2027-03-31" });
    expect(archive.length).toBeLessThanOrEqual(await prisma.document.count());
    const source = await loadBackupSource(prisma);
    expect(source.walletTransactions).toHaveLength(
      await prisma.walletTransaction.count({ where: { cancelledAt: null } }),
    );
    expect(source.documents).toHaveLength(
      await prisma.document.count({ where: { discardedAt: null } }),
    );
    expect(source.settings.taxRateRules.length).toBeGreaterThan(0);
    expect(source.settings.company).toMatchObject({
      name: "架空商会株式会社",
      foundedOn: "2026-11-02",
    });
    expect(source.settings.company).not.toHaveProperty("setupWalletsSkippedAt");
    const files = await buildBackupFiles(source, { now: new Date() });
    expect(files.map((file) => file.path)).toContain("ledger.beancount");
    expect(files.map((file) => file.path)).toContain("manifest.json");
  });
});
