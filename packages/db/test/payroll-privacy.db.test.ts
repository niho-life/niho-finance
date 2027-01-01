import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildBeancount,
  buildBudgetComparison,
  buildCashbook,
  buildFreeeJournalExport,
  buildGeneralLedger,
  buildJournal,
  csvText,
  handoverPeriod,
  journalCsvRows,
  planHandoverBooks,
  buildYayoiJournalExport,
  type ReportSource,
} from "@niho-finance/reports";
import {
  appendAuditLog,
  canHandlePayroll,
  createUser,
  updateUser,
  resolveUserAccess,
  newId,
  createEmployee,
  listEmployees,
  setEmployeeActive,
  confirmPayrollRun,
  loadPayrollDraft,
  confirmBonusRun,
  loadBonusDraft,
  loadPayrollPayoutCandidates,
  loadOutgoingMatches,
  applyOutgoingMatch,
  postJournalEntryInTransaction,
  saveEntryTemplate,
  voidJournalEntryInTransaction,
  listJournalEntries,
  getJournalEntryDetail,
  loadEntryHistory,
  searchAll,
  searchKind,
  loadActionCenter,
  loadCommentActions,
  postBookComment,
  listCalendarItems,
  loadFinancialStatementsSource,
  loadReportSource,
  loadCashPlan,
  saveCashPlanLine,
  setCashPlanLineDeleted,
  loadTransferOptions,
  createTransferBatch,
  recordHandoverRequest,
  findHandoverRequest,
  recordHandoverReady,
  findLinkCandidates,
  getDocumentDetail,
  HANDOVER_PACKAGE_AUDIT_ACTION,
  downloadTransferBatch,
  toDbDate,
  type Tx,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { seededRefs } from "./support/refs";

const name = "架空 花子";
const actor = "privacy@example.com";
const today = "2026-12-25";

const plannedHire = (kind: "hire" | "once") => ({
  kind,
  name,
  direction: "out" as const,
  amount: "324159",
  startMonth: "2027-01",
  endMonth: "2027-01",
  growthYen: "0",
  growthBps: 0,
  timing: 0,
  accountId: null,
  partnerId: null,
  segmentId: null,
  counterparty: null,
  insured: true,
});

/** 入金・出金 and 売上・費用 of each month, never offset against each other. */
function signedTotals(
  movements: readonly {
    cashMonth: string | null;
    profitMonth: string | null;
    amount: bigint;
    profit: bigint;
  }[],
) {
  const totals: Record<string, bigint> = {};
  const add = (kind: string, month: string | null, amount: bigint) => {
    if (!month || amount === 0n) return;
    const key = `${kind} ${month} ${amount > 0n ? "in" : "out"}`;
    totals[key] = (totals[key] ?? 0n) + amount;
  };
  for (const row of movements) {
    add("cash", row.cashMonth, row.amount);
    add("profit", row.profitMonth, row.profit);
  }
  return totals;
}
const rollback = new Error("rollback");
const json = (value: unknown) =>
  JSON.stringify(value, (_, item: unknown) => (typeof item === "bigint" ? item.toString() : item));

function totals(source: ReportSource) {
  const accounts = new Map<string, bigint>();
  for (const entry of source.entries)
    for (const line of entry.lines) {
      const key = line.accountId + ":" + line.side;
      accounts.set(key, (accounts.get(key) ?? 0n) + line.amount);
    }
  return { order: source.entries.map((entry) => [entry.id, entry.no, entry.entryDate]), accounts };
}

async function makeEntries(tx: Tx) {
  const refs = await seededRefs(tx);
  const { fiscalYear1 } = refs;
  for (const employee of await listEmployees(tx)) {
    if (employee.isActive)
      await setEmployeeActive(tx, { id: employee.id, isActive: false }, { actor });
  }
  const { employee } = await createEmployee(
    tx,
    {
      name,
      kind: "employee",
      birthDate: "1992-09-09",
      basePay: 287_639n,
      commuteAllowance: 0n,
      socialInsured: true,
      insuredFrom: "2026-12-01",
      healthSmr: 280_000n,
      pensionSmr: 280_000n,
      employmentInsured: true,
      taxColumn: "kou",
      dependents: 0,
      residentTax: 0n,
    },
    { actor, today },
  );
  const salary = await loadPayrollDraft(tx, "2026-12");
  const run = await confirmPayrollRun(
    tx,
    {
      ...salary.input,
      paymentDate: today,
      payFromWalletId: null,
      // Its own monthly deadlines: another file may have paid the half-year one already.
      withholdingSpecialDue: false,
      residentTaxSpecialDue: false,
    },
    { actor },
  );
  const bonus = await loadBonusDraft(tx, "2026-12");
  const award = await confirmBonusRun(
    tx,
    {
      ...bonus.input,
      paymentDate: "2026-12-10",
      title: "冬季賞与",
      payFromWalletId: null,
      withholdingSpecialDue: false,
      items: bonus.input.items.map((item) => ({ ...item, bonus: 417_653n })),
    },
    { actor },
  );
  const wallet = await tx.wallet.findFirstOrThrow({ where: { isActive: true, kind: "bank" } });
  const candidate = (await loadPayrollPayoutCandidates(tx)).find(
    (row) => row.sourceId === run.id && row.employeeIds.includes(employee.id),
  )!;
  const statement = await tx.walletTransaction.create({
    data: {
      id: newId(),
      walletId: wallet.id,
      txnDate: toDbDate(today),
      amount: -candidate.amount,
      descriptionRaw: "給与振込",
      externalId: newId(),
    },
  });
  const choices = await loadOutgoingMatches(tx, today);
  expect(choices.get(statement.id)).toEqual([
    { kind: "payroll", id: "", amount: candidate.amount, name: "給与の支払", restricted: true },
  ]);
  await expect(
    applyOutgoingMatch(
      tx,
      statement.id,
      { kind: "payroll", id: run.id, employeeIds: [employee.id], sourceKind: "monthly" },
      { actor },
    ),
  ).rejects.toThrow("給与を扱う権限");
  const settlement = newId();
  const retirement = newId();
  const post = (sourceId: string, amount: bigint) =>
    postJournalEntryInTransaction(
      tx,
      {
        fiscalYearId: fiscalYear1.id,
        entryDate: today,
        kind: "normal",
        sourceKind: "payroll",
        sourceId,
        description: name,
        lines: [
          {
            side: "debit",
            accountId: refs.account("2100"),
            amount,
            taxCategoryCode: "na",
            taxAmount: 0n,
            description: name,
          },
          {
            side: "credit",
            accountId: wallet.accountId,
            subAccountId: wallet.subAccountId,
            amount,
            taxCategoryCode: "na",
            taxAmount: 0n,
            description: name,
          },
        ],
      },
      { actor },
    );
  // Legacy descriptions are posted directly so the new writer cannot make this test pass by itself.
  const payout = await post("payout:" + newId(), candidate.amount);
  await expect(
    saveEntryTemplate(
      tx,
      payout.id,
      { name: "架空の給与", amounts: [true, true] },
      { actor },
      { payrollDetail: true },
    ),
  ).rejects.toThrow("テンプレートに保存できません");
  const yearEnd = await post(settlement, 31_219n);
  await tx.payrollYearEnd.create({
    data: {
      id: settlement,
      year: 2026,
      employeeId: employee.id,
      settledRunId: run.id,
      tableId: "year-end-2026",
      snapshot: {},
      annualTax: 31_219n,
      difference: 31_219n,
      settlementEntryId: yearEnd.id,
      confirmedBy: actor,
    },
  });
  const retired = await post(retirement, 6_154_741n);
  await tx.retirementPayment.create({
    data: {
      id: retirement,
      employeeId: employee.id,
      journalEntryId: retired.id,
      paidOn: toDbDate(today),
      amount: 6_154_741n,
      incomeTax: 0n,
      municipalTax: 0n,
      prefecturalTax: 0n,
      withholdingSpecialDue: false,
      encrypted: "fixture",
    },
  });
  const unknown = await post(newId(), 43_167n);
  const originals = [run.payEntry!, award.payEntry!, payout, yearEnd, retired, unknown];
  const ids = [];
  for (const entry of originals) {
    const { reversal } = await voidJournalEntryInTransaction(tx, entry.id, {
      actor,
      reason: entry === run.payEntry || entry === award.payEntry ? "検証" : name,
    });
    ids.push(entry.id, reversal.id);
  }
  await saveCashPlanLine(tx, null, plannedHire("hire"), { actor, payrollDetail: true });
  const viewer = await createUser(
    tx,
    { role: "viewer", email: "privacy-viewer@example.com" },
    { actor },
  );
  const owner = await tx.user.findFirstOrThrow({ where: { role: "owner", isActive: true } });
  for (const user of [viewer, owner])
    await postBookComment(tx, user.id, {
      subject: { target: "entry", targetId: payout.id },
      body: "確認してください",
    });
  return { ids, choices, yearId: fiscalYear1.id, number: payout.no, accountId: wallet.accountId };
}

describe.skipIf(!hasTestDatabase)("payroll privacy", () => {
  // The cash plan starts on the day it is made, and its months are checked below.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${today}T00:00:00Z`));
  });
  afterEach(() => vi.useRealTimers());

  it("round-trips permissions, clears them on role changes and records both values", async () => {
    await expect(
      testPrisma().$transaction(async (tx) => {
        const user = await createUser(tx, { email: actor, role: "accountant" }, { actor });
        expect(user.payrollAccess).toBe(false);
        await updateUser(tx, { id: user.id, payrollAccess: true }, { actor });
        const access = await resolveUserAccess(tx, actor);
        expect(access.state === "registered" && canHandlePayroll(access.user)).toBe(true);
        const log = await tx.auditLog.findFirstOrThrow({
          where: { entityId: user.id, action: "user.update" },
        });
        expect(log.before).toMatchObject({ payrollAccess: false });
        expect(log.after).toMatchObject({ payrollAccess: true });
        const owner = await updateUser(tx, { id: user.id, role: "owner" }, { actor });
        expect(owner.payrollAccess).toBe(false);
        expect(canHandlePayroll(owner)).toBe(true);
        expect(
          (await updateUser(tx, { id: user.id, role: "accountant" }, { actor })).payrollAccess,
        ).toBe(false);
        const migration = readFileSync(
          new URL(
            "../prisma/migrations/20261230180000_503_payroll_access/migration.sql",
            import.meta.url,
          ),
          "utf8",
        );
        await tx.user.update({ where: { id: user.id }, data: { isActive: false } });
        await tx.$executeRawUnsafe(migration.match(/UPDATE "app_user"[^;]+/)![0]);
        expect((await tx.user.findUniqueOrThrow({ where: { id: user.id } })).payrollAccess).toBe(
          true,
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("checks every book, export and task surface before serializing", async () => {
    await expect(
      testPrisma().$transaction(
        async (tx) => {
          const { ids, choices, yearId, number, accountId } = await makeEntries(tx);
          const { ownTarget } = await import("../src/own-target");
          expect(await ownTarget(tx, "entry", ids[4]!, false, false)).toBeUndefined();
          expect(await ownTarget(tx, "entry", ids[4]!, true, false)).toBe(false);
          const full = await loadReportSource(tx, { payrollDetail: true });
          const year = full.fiscalYears.find((row) => row.id === yearId)!;
          for (const payrollDetail of [true, false]) {
            const requestId = await recordHandoverRequest(
              tx,
              {
                fiscalYearId: year.id,
                fiscalYearNo: year.no,
                from: year.startDate,
                to: year.endDate,
                includeDocuments: false,
                estimateBytes: 100,
                payrollDetail,
              },
              { actor },
            );
            expect((await findHandoverRequest(tx, requestId))?.payrollDetail).toBe(payrollDetail);
            const made = { requestId, key: "packages/a.zip", fileCount: 1, bytes: 1 };
            await recordHandoverReady(tx, { ...made, payrollDetail }, { actor });
            expect((await findHandoverRequest(tx, requestId))?.payrollDetail).toBe(payrollDetail);
          }
          // A job of an older release does not say what it left out: ask for the permission.
          const oldJob = await recordHandoverRequest(
            tx,
            {
              fiscalYearId: year.id,
              fiscalYearNo: year.no,
              from: year.startDate,
              to: year.endDate,
              includeDocuments: false,
              estimateBytes: 100,
              payrollDetail: false,
            },
            { actor },
          );
          await appendAuditLog(tx, {
            actor,
            action: HANDOVER_PACKAGE_AUDIT_ACTION,
            entity: "export",
            entityId: oldJob,
            after: { phase: "ready", requestId: oldJob, key: "packages/b.zip" },
          });
          expect(await findHandoverRequest(tx, oldJob)).toMatchObject({
            state: "ready",
            payrollDetail: true,
          });

          // Links made by an older release kept the name in the log, removed links included.
          const documentId = newId();
          await tx.document.create({
            data: {
              id: documentId,
              kind: "other",
              storageKey: documentId,
              sha256: documentId,
              txnDate: toDbDate(today),
              amount: 43_167n,
              uploadedBy: actor,
              mime: "application/pdf",
              byteSize: 1,
              source: "upload",
            },
          });
          const target = { kind: "journal_entry", id: ids[4], description: name, amount: "43167" };
          for (const [action, change] of [
            ["document.link", { after: target }],
            ["document.unlink", { before: target }],
          ] as const)
            await appendAuditLog(tx, {
              actor,
              action,
              entity: "document",
              entityId: documentId,
              ...change,
            });
          expect(json(await getDocumentDetail(tx, documentId))).not.toContain(name);
          expect(json(await getDocumentDetail(tx, documentId, { payrollDetail: true }))).toContain(
            name,
          );
          expect(json(await findLinkCandidates(tx, { documentId }))).not.toContain(name);

          expect(json(full)).toContain(name);
          const fullPlan = signedTotals(
            (await loadCashPlan(tx, today, full, 12, { payrollDetail: true })).view.movements,
          );
          expect(fullPlan["profit 2026-12 in"]).toBeGreaterThan(0n);
          for (const role of ["accountant", "viewer"] as const) {
            const options = { payrollDetail: canHandlePayroll({ role, payrollAccess: false }) };
            const source = await loadFinancialStatementsSource(tx, options);
            const period = handoverPeriod(source, yearId);
            const list = await listJournalEntries(tx, { status: "all" }, 1, {
              ...options,
              pageSize: 1000,
            });
            const detail = await Promise.all(
              ids.map((id) => getJournalEntryDetail(tx, id, options)),
            );
            const history = await loadEntryHistory(tx, ids, options);
            const wallet = source.wallets.find((row) => row.accountId === accountId)!;
            const books = await planHandoverBooks({
              source,
              fiscalYearId: yearId,
              fixedAssets: [],
              fixedAssetRegister: [],
              screens: {
                trialBalanceCsv: { rows: [], count: 0 },
                monthlyCsv: { rows: [], count: 0 },
                trialBalancePdf: () => Promise.resolve(new Uint8Array()),
                statementsPdf: () => Promise.resolve(new Uint8Array()),
              },
            });
            const checks = {
              list,
              detail,
              history,
              transactionsCsv: csvText(list.rows.map((row) => [row.description, row.amount])),
              journal: buildJournal(source, period),
              journalCsv: journalCsvRows(buildJournal(source, period).entries),
              ledger: buildGeneralLedger(source, period, { accountId }),
              cashbook: buildCashbook(source, period, wallet),
              freee: buildFreeeJournalExport(source, period),
              yayoi: buildYayoiJournalExport(source, period),
              beancount: buildBeancount(source, period),
              handover: books.entries.map((entry) =>
                new TextDecoder(entry.path.includes("yayoi") ? "shift_jis" : "utf-8").decode(
                  entry.content,
                ),
              ),
              // The query echoes the searched name; only the hits must stay clean.
              search: (await searchAll(tx, name, options)).groups,
              searchList: await listJournalEntries(tx, { q: name, status: "all" }, 1, options),
              searchByNumber: await searchKind(tx, String(number), "entry", options),
              actions: await loadActionCenter(tx, today, { ...options, commentRole: role }),
              calendar: await listCalendarItems(tx, options),
              matches: [...choices],
              comments: await loadCommentActions(tx, role, options),
              plan: await loadCashPlan(tx, today, source, 12, options),
              budget: buildBudgetComparison(
                source,
                { ...period, segmentId: source.segments[0]!.id },
                [],
                options,
              ),
            };
            for (const [surface, value] of Object.entries(checks)) {
              expect(json(value), role + " " + surface).not.toContain(name);
            }
            expect(json(checks.plan)).not.toContain("324159");
            // Summed without mixing signs, so the rows still add up to the totals of each month.
            expect(signedTotals(checks.plan.view.movements)).toEqual(fullPlan);
            expect(checks.search.some((group) => group.kind === "entry")).toBe(false);
            expect(checks.searchList.rows.every((row) => !ids.includes(row.id))).toBe(true);
            expect(checks.searchByNumber.group.hits).toContainEqual(
              expect.objectContaining({ description: "給与の支払" }),
            );
            expect(totals(source)).toEqual(totals(full));
            expect(detail.map((row) => row?.description)).toEqual(
              expect.arrayContaining(["給与の支払", "年末調整の精算", "退職手当", "給与の仕訳"]),
            );
            expect(
              history
                .filter((row) => ids.slice(4).includes(row.entryId!))
                .every((row) => row.before === null && row.after === null && row.reason === null),
            ).toBe(true);
          }
          const hire = await tx.cashPlanLine.findFirstOrThrow({ where: { kind: "hire", name } });
          await expect(setCashPlanLineDeleted(tx, hire.id, true, { actor })).rejects.toThrow(
            "予定の採用は、給与を扱う権限",
          );
          for (const id of [null, hire.id])
            await expect(
              saveCashPlanLine(tx, id, plannedHire(id ? "once" : "hire"), { actor }),
            ).rejects.toThrow("予定の採用は、給与を扱う権限");
          await expect(loadTransferOptions(tx, "payroll")).rejects.toThrow("給与を扱う権限");
          await expect(loadTransferOptions(tx, "bonus")).rejects.toThrow("給与を扱う権限");
          await expect(loadTransferOptions(tx, "general")).resolves.toHaveProperty("rows");
          await expect(
            createTransferBatch(
              tx,
              { kind: "payroll" } as Parameters<typeof createTransferBatch>[1],
              actor,
            ),
          ).rejects.toThrow("給与を扱う権限");
          const wallet = await tx.wallet.findFirstOrThrow({ where: { kind: "bank" } });
          const batch = await tx.transferBatch.create({
            data: {
              id: newId(),
              requestKey: crypto.randomUUID(),
              kind: "bonus",
              walletId: wallet.id,
              transferDate: toDbDate(today),
              count: 1,
              total: 417653n,
              sourceRefs: ["bonus:fictional"],
              encrypted: "fixture",
              createdBy: actor,
            },
          });
          await expect(downloadTransferBatch(tx, batch.id, actor)).rejects.toThrow(
            "給与を扱う権限",
          );
          throw rollback;
        },
        { timeout: 120000 },
      ),
    ).rejects.toBe(rollback);
  });
});
