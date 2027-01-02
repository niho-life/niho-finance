// Requires features: expenses journal-export
import { expect, it, vi } from "vitest";
import { expenses } from "../src/features/expenses";
import { journalExport } from "../src/features/journal-export";
import { hasTestDatabase } from "./support/database";
import {
  day,
  owner,
  registerCompany,
  setupAccounting,
  withFeatureDatabase,
} from "./support/feature-database";

import { randomBytes } from "node:crypto";
import {
  createUser,
  getCompanyFeatures,
  getExpenseReport,
  listExpenseItems,
  loadActionCenter,
  newId,
  payExpenseClaims,
  registerDocument,
  saveDirectoryEmployee,
  saveExpenseReport,
  transitionExpenseReport,
} from "../src";
import { email } from "./support/feature-database";
import { transfer } from "./support/feature-transfer";
import { exportPending } from "./support/feature-exports";

vi.mock("../src/features", () => ({
  get features() {
    return [expenses, journalExport];
  },
}));

it.skipIf(!hasTestDatabase)("経費だけで証憑を添えた申請を承認・振込・精算して仕訳を渡す", () =>
  withFeatureDatabase("expenses_only", async (db) => {
    await registerCompany(db);
    const wallet = await setupAccounting(db);
    expect(await getCompanyFeatures(db)).toMatchObject({
      expenseRequests: true,
      payables: true,
      attendance: false,
      customers: false,
      dealProfit: false,
      hours: false,
      invoicing: false,
      payroll: false,
    });
    const approver = await db.user.findUniqueOrThrow({ where: { email: owner.actor } });
    const employeeId = await saveDirectoryEmployee(
      db,
      null,
      {
        name: "架空 花子",
        kind: "employee",
        hiredOn: "2026-01-01",
      },
      owner,
    );
    const staff = await createUser(
      db,
      { email, role: "employee", employeeId, managerId: approver.id },
      owner,
    );
    const { document } = await registerDocument(
      db,
      {
        kind: "receipt",
        storageKey: "documents/2026/12/" + newId() + ".pdf",
        originalName: "架空領収書.pdf",
        mime: "application/pdf",
        byteSize: 100,
        sha256: randomBytes(32).toString("hex"),
        source: "upload",
      },
      { actor: email },
    );
    const item = (await listExpenseItems(db)).find((row) => row.transportDefault)!;
    const report = await saveExpenseReport(
      db,
      {
        title: "架空の立替",
        lines: [
          {
            itemId: item.id,
            documentId: document.id,
            spentOn: day,
            amount: "1200",
            description: "架空交通費",
            registration: "none",
            taxRate: "10",
          },
        ],
      },
      staff,
    );
    await transitionExpenseReport(db, report, "submit", "", staff);
    const actions = () =>
      loadActionCenter(db, day, {
        commentRole: "owner",
        expenseApprovalActorId: approver.id,
        showExpenseReportsToPay: true,
      });
    expect((await actions()).items).toContainEqual(
      expect.objectContaining({ key: "expense-approval:" + report }),
    );
    await transitionExpenseReport(db, report, "approve", "", approver);
    const payable = await getExpenseReport(db, report, staff);
    expect(payable).toMatchObject({ status: "payable", claims: [{ amount: 1200n }] });
    expect((await actions()).items).toContainEqual(
      expect.objectContaining({ key: "expense-payment:" + report }),
    );
    await transfer(db, employeeId, wallet.id);
    await payExpenseClaims(
      db,
      {
        claimantId: staff.id,
        claimIds: payable!.claims.map((row) => row.id),
        walletId: wallet.id,
        paidOn: day,
      },
      owner,
    );
    expect(await getExpenseReport(db, report, staff)).toMatchObject({ status: "paid" });
    await exportPending(db, "1200");
  }),
);
