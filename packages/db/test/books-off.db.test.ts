import { describe, expect, it } from "vitest";
import { buildTrialBalance } from "@niho-finance/reports";
import {
  cancelInvoicePayment,
  cancelJournalExport,
  cancelPayrollPayment,
  confirmPayrollRun,
  createEmployee,
  createInvoiceDraft,
  createJournalExport,
  createUser,
  downloadJournalExport,
  getExpenseReport,
  getInvoiceDetail,
  issueInvoice,
  listExpenseItems,
  listPayrollSchedule,
  loadJournalExports,
  loadPayrollDraft,
  loadReportSource,
  payExpenseClaims,
  postPayrollPayment,
  recordInvoicePayment,
  saveExpenseReport,
  saveExportNames,
  savePayrollSettings,
  setCompanyFeature,
  transitionExpenseReport,
  voidInvoice,
} from "../src";
import { createPrismaClient } from "../src/client";
import { seedDatabase } from "../src/seed";
import { describeDatabaseUrl } from "../src/env";
import { lockFiscalYearOn } from "../src/entries";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = { actor: "owner@example.com", payrollDetail: true };
describe.skipIf(!hasTestDatabase)("帳簿を別のソフトに置く会社", () => {
  it("業務の仕訳を渡し、取消と再取得を経て帳簿を再開する", async () => {
    const admin = testPrisma();
    const url = new URL(process.env.DATABASE_URL!);
    const base = describeDatabaseUrl(url.toString()).database;
    const name = base + "_books_off";
    if (!/^[a-z0-9_]+$/u.test(name)) throw new Error("invalid test database");
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${base}_journal_template"`);
    url.pathname = "/" + name;
    const db = createPrismaClient({ databaseUrl: url.toString() });
    const other = createPrismaClient({ databaseUrl: url.toString() });
    try {
      const { fiscalYearId } = await seedDatabase(db, { withoutEntries: true });
      const toggle = (enabled: boolean) => setCompanyFeature(db, "books", enabled, actor);
      const owner = await db.user.findFirstOrThrow();
      const wallet = await db.wallet.findFirstOrThrow({ where: { kind: "bank" } });
      const partner = await db.partner.findFirstOrThrow({ where: { kind: "customer" } });
      const day = "2027-04-01";
      await expect(db.$transaction((tx) => lockFiscalYearOn(tx, day))).rejects.toThrow();
      await db.fiscalYear.update({
        where: { id: fiscalYearId },
        data: { lockedThrough: new Date("2026-12-31") },
      });
      await expect(toggle(false)).rejects.toThrow("締めた月 1 件");
      await db.fiscalYear.update({ where: { id: fiscalYearId }, data: { lockedThrough: null } });
      await toggle(false);
      const invoice = await createInvoiceDraft(
        db,
        {
          docType: "invoice",
          partnerId: partner.id,
          issueDate: day,
          dueDate: "2027-05-31",
          title: "架空請求",
          pricesIncludeTax: false,
          lines: [
            { name: "架空商品", quantity: "1", unitPrice: "10000", taxCategoryCode: "sales_10" },
          ],
        },
        actor,
      );
      await issueInvoice(db, invoice.id, actor);
      expect(await db.fiscalYear.count()).toBe(2);
      expect(await db.auditLog.count({ where: { action: "fiscal_year.create" } })).toBe(1);
      await recordInvoicePayment(
        db,
        invoice.id,
        { paidOn: day, walletId: wallet.id, amount: "11000", fee: "0", walletTransactionId: "" },
        actor,
      );
      await cancelInvoicePayment(
        db,
        invoice.id,
        {
          paymentId: (await getInvoiceDetail(db, invoice.id, { today: day }))!.payments[0]!.id,
          reason: "架空の訂正",
        },
        actor,
      );
      await voidInvoice(db, invoice.id, { reason: "架空の取消" }, actor);
      expect(await db.journalEntry.count({ where: { sourceKind: "invoice" } })).toBe(4);
      const { employee } = await createEmployee(
        db,
        {
          kind: "employee",
          name: "架空 従業員",
          birthDate: "1989-06-01",
          hiredOn: "2026-11-02",
          basePay: "240000",
          commuteAllowance: "2000",
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
          dependents: "0",
          residentTax: "0",
        },
        actor,
      );
      const member = await createUser(
        db,
        {
          email: "worker@example.com",
          role: "employee",
          employeeId: employee.id,
          managerId: owner.id,
        },
        actor,
      );
      const staff = { id: member.id, email: member.email, role: "employee" as const };
      const approver = { id: owner.id, email: owner.email, role: "owner" as const };
      const item = (await listExpenseItems(db)).find((row) => row.transportDefault)!;
      const report = await saveExpenseReport(
        db,
        {
          title: "架空立替",
          lines: [{ itemId: item.id, amount: "1200", description: "架空交通費", spentOn: day }],
        },
        staff,
      );
      await transitionExpenseReport(db, report, "submit", "", staff);
      await transitionExpenseReport(db, report, "approve", "", approver);
      const claims = (await getExpenseReport(db, report, staff))!.claims;
      await payExpenseClaims(
        db,
        {
          claimantId: member.id,
          claimIds: claims.map((row) => row.id),
          walletId: wallet.id,
          paidOn: day,
        },
        actor,
      );
      const accountant = { actor: "accountant@example.com", payrollDetail: false };
      const beforePayroll = await loadJournalExports(db, accountant);
      expect(beforePayroll.canExport).toBe(true);
      const exported = await createJournalExport(db, "freee", accountant);
      expect(exported.count).toBe(beforePayroll.total);
      await cancelJournalExport(db, exported.id, accountant);
      await savePayrollSettings(
        db,
        {
          kenpoPrefecture: "14",
          employmentInsuranceBusiness: "general",
          proration: "calendar",
          weekdays: [1, 2, 3, 4, 5],
        },
        actor,
      );
      const draft = await loadPayrollDraft(db, "2027-02");
      await confirmPayrollRun(
        db,
        { ...draft.input, paymentDate: "2027-02-25", payFromWalletId: wallet.id },
        actor,
      );
      const tax = (await listPayrollSchedule(db)).find((row) => row.amount > 0n)!;
      const payment = await postPayrollPayment(
        db,
        {
          calendarItemId: tax.id,
          walletId: wallet.id,
          paymentDate: tax.dueDate,
          amount: String(tax.amount),
        },
        actor,
      );
      const pending = await loadJournalExports(db, actor);
      expect(pending.entries.length).toBe(await db.journalEntry.count());
      expect(pending.entries[0]?.date).toBe("2027-02-25");
      expect(pending.entries.at(-1)?.date).toBe(day);
      expect((await loadJournalExports(db, accountant)).canExport).toBe(false);
      expect(
        (await loadJournalExports(db, {})).entries.find((row) => row.id === payment.entry.id)
          ?.amount,
      ).toBeNull();
      await expect(createJournalExport(db, "freee", { actor: actor.actor })).rejects.toThrow(
        "給与の閲覧権限",
      );
      const results = await Promise.allSettled([
        createJournalExport(db, "freee", actor),
        createJournalExport(other, "freee", actor),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const first = await db.journalExport.findFirstOrThrow({ where: { cancelledAt: null } });
      expect(first.count).toBe(pending.entries.length);
      expect((await loadJournalExports(db, actor)).entries).toHaveLength(0);
      await saveExportNames(
        db,
        { [pending.accounts[0]!.id]: "架空科目", [pending.accounts[1]!.id]: "架空科目二" },
        actor,
      );
      expect(await db.auditLog.count({ where: { action: "account.export_name" } })).toBe(2);
      expect((await downloadJournalExport(db, first.id, actor))?.content).toEqual(first.content);
      await cancelPayrollPayment(db, tax.id, actor);
      const next = await createJournalExport(db, "yayoi", actor);
      expect(next.count).toBe(1);
      const reversed = await db.journalExportEntry.findFirstOrThrow({
        where: { exportId: next.id },
        include: { entry: true },
      });
      expect(reversed.entry.reversalOfId).toBe(payment.entry.id);
      await expect(cancelJournalExport(db, first.id, actor)).rejects.toThrow("直近");
      await cancelJournalExport(db, next.id, actor);
      expect((await loadJournalExports(db, actor)).entries).toHaveLength(1);
      expect((await createJournalExport(db, "yayoi", actor)).no).toBe(4);
      expect(await db.journalExportEntry.count({ where: { entryId: reversed.entryId } })).toBe(2);
      await toggle(true);
      const source = await loadReportSource(db, actor);
      for (const fiscalYear of source.fiscalYears) {
        const trial = buildTrialBalance(source, {
          fiscalYear,
          from: fiscalYear.startDate,
          to: fiscalYear.endDate,
          preset: "year",
          segmentId: null,
        });
        expect(trial.check.ok).toBe(true);
      }
      await expect(db.$transaction((tx) => lockFiscalYearOn(tx, "2028-04-01"))).rejects.toThrow();
    } finally {
      await Promise.all([db.$disconnect(), other.$disconnect()]);
      await admin.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
    }
  }, 60000);
  it("既存の帳簿専用記録の名前と件数を示す", async () => {
    const db = testPrisma();
    await expect(setCompanyFeature(db, "books", false, actor)).rejects.toThrow(
      /明細 \d+ 件.*開始残高 \d+ 件/u,
    );
  });
});
