import { payrollEntrySelect, payrollRedactions } from "./payroll-privacy";
import {
  abs,
  dateParts,
  isCalendarDate,
  lastDayOfMonth,
  parseYenInput,
  BOOK_CHECK_KINDS,
  DOCUMENT_KIND_LABELS,
  findBookChecks,
  type BookCheckFinding,
  type BookCheckKind,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { listCalendarItems } from "./calendar";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { ACTION_EVIDENCE_WHERE } from "./documents";
import { SettingsError } from "./errors";
import { ASSET_EXPENSE_KEEP_ACTION } from "./fixed-asset-expenses";
import { partnerRegistrationAt } from "./registry-check";
import { runInTransaction } from "./transaction";
import { waitForOriginalWhere } from "./evidence-correspondence";
import { countOpenReceivableInvoices } from "./invoices";
import { listOpenExpenseReports } from "./expense-reports";
import { PENDING_STATEMENT_WORK_WHERE } from "./statement-pending";
import { listStatementCoverage } from "./statement-gaps";
import { loadExpenseSchedules } from "./expense-schedules";
import { loadMonthlyAdjustments } from "./monthly-adjustments";
import { listWalletBalanceRows } from "./year-end";
import { PAYROLL_SUB_ACCOUNTS, yearMonthOf } from "@niho-finance/payroll";
import { listPayrollSchedule, loadPayrollPayoutCandidates } from "./payroll";

export type MonthlyReviewList = "statements" | "evidence" | "waiting" | "originals";
export const MONTHLY_REVIEW_PAGE_SIZE = 50;

function reviewScopes(from: CalendarDate, to: CalendarDate) {
  const range = { gte: toDbDate(from), lte: toDbDate(to) };
  return {
    statements: { ...PENDING_STATEMENT_WORK_WHERE, txnDate: range },
    evidence: { AND: [ACTION_EVIDENCE_WHERE, { OR: [{ txnDate: range }, { txnDate: null }] }] },
    waiting: { status: "waiting" as const, spentOn: range },
    originals: {
      ...waitForOriginalWhere,
      OR: [
        { document: { txnDate: range } },
        { document: { txnDate: null }, receivedOn: range },
        { document: { txnDate: null }, receivedOn: null },
      ],
    },
  };
}

/** The checks use the same scopes as their lists. Undated evidence remains visible in every month. */
export async function loadMonthlyReview(
  db: Db,
  from: CalendarDate,
  to: CalendarDate,
  today: CalendarDate,
  options: { payrollDetail?: boolean } = {},
) {
  const scope = reviewScopes(from, to);
  const [
    statements,
    evidence,
    waiting,
    originals,
    wallets,
    calendar,
    receivables,
    observed,
    reports,
    payroll,
    adjustments,
    coverage,
  ] = await Promise.all([
    db.walletTransaction.count({ where: scope.statements }),
    db.document.count({ where: scope.evidence }),
    db.expenseWait.count({ where: scope.waiting }),
    db.documentEmail.count({ where: scope.originals }),
    listWalletBalanceRows(db, to),
    listCalendarItems(db, options),
    countOpenReceivableInvoices(db, today),
    db.monthlyWalletBalance.findMany({ where: { monthEnd: toDbDate(to) } }),
    listOpenExpenseReports(db, { from, to }),
    loadPayrollBalanceChecks(db, to),
    loadMonthlyAdjustments(db, to.slice(0, 7), today),
    listStatementCoverage(db, today, { until: to }),
  ]);
  const manual = new Map(observed.map((row) => [row.walletId, row.amount]));
  const balanceRows = wallets
    .map((wallet) => {
      const amount = manual.get(wallet.walletId);
      return amount === undefined
        ? { ...wallet, manual: false }
        : {
            ...wallet,
            manual: true,
            statementBalance: amount,
            statementDate: to,
            difference: amount - wallet.ledgerBalance,
          };
    })
    .filter(
      (wallet) => wallet.difference !== null || ["bank", "card", "stripe"].includes(wallet.kind),
    );
  const balances = balanceRows.filter((wallet) =>
    wallet.difference === null
      ? ["bank", "card", "stripe"].includes(wallet.kind)
      : wallet.difference !== 0n,
  );
  const deadlines = calendar
    .flatMap((group) => group.open)
    .filter((item) => item.dueDate <= to && item.dueDate < today).length;
  return {
    statements,
    statementGaps: coverage.filter(({ gap }) => gap !== null).length,
    evidence,
    waiting,
    originals,
    balances,
    balanceRows,
    deadlines,
    receivables,
    expenseReports: {
      count: reports.length,
      amount: reports.reduce((sum, row) => sum + row.amount, 0n),
    },
    payroll,
    adjustments,
    prepaid: adjustments ? null : await loadExpenseSchedules(db, to),
  };
}

export async function recordMonthlyWalletBalance(
  db: Db,
  walletId: string,
  monthEnd: string,
  value: string,
  actor: string,
) {
  if (!isCalendarDate(monthEnd)) throw new SettingsError("月末日を確認してください");
  const date = dateParts(monthEnd);
  if (monthEnd > todayInJapan() || monthEnd !== lastDayOfMonth(date.year, date.month)) {
    throw new SettingsError("経過した月末日を選んでください");
  }
  const amount = parseYenInput(value, { allowNegative: true });
  if (amount === null || abs(amount) > 999_999_999_999n) {
    throw new SettingsError("残高を円で入力してください");
  }
  await runInTransaction(db, async (tx) => {
    const found = await tx.$queryRawUnsafe<{ id: string }[]>(
      "SELECT id FROM wallet WHERE id = $1 AND is_active AND kind IN ('bank', 'card', 'stripe') FOR UPDATE",
      walletId,
    );
    if (!found.length) throw new SettingsError("照合する口座を確認してください");
    const identity = { walletId, monthEnd: toDbDate(monthEnd) };
    const where = { walletId_monthEnd: identity };
    const before = await tx.monthlyWalletBalance.findUnique({ where });
    if (before?.amount === amount) return;
    const after = await tx.monthlyWalletBalance.upsert({
      where,
      create: { ...identity, amount, actor },
      update: { amount, actor },
    });
    await appendAuditLog(tx, {
      actor,
      action: "monthly_wallet_balance.record",
      entity: "monthly_wallet_balance",
      entityId: walletId,
      before,
      after,
    });
  });
}

/** Compare payroll liability subaccounts with unpaid deadlines and accrued net pay. */
async function loadPayrollBalanceChecks(db: Db, through: CalendarDate) {
  const [schedule, payouts, lines] = await Promise.all([
    listPayrollSchedule(db),
    loadPayrollPayoutCandidates(db),
    db.journalLine.findMany({
      where: {
        account: { code: { in: ["2300", "2100", "2110"] } },
        journalEntry: { status: "posted", entryDate: { lte: toDbDate(through) } },
      },
      select: {
        side: true,
        amount: true,
        account: { select: { code: true } },
        subAccount: { select: { name: true } },
      },
    }),
  ]);
  const throughMonth = yearMonthOf(through);
  const expected = new Map<string, Money>();
  const add = (account: string, name: string, amount: Money) => {
    const key = account + ":" + name;
    expected.set(key, (expected.get(key) ?? 0n) + amount);
  };
  for (const item of schedule) {
    const belongs = [...item.payMonths, ...item.bonusMonths, ...item.yearEndMonths].some(
      (month) => month <= throughMonth,
    );
    if (!belongs || item.completedAt) continue;
    const sub =
      item.category === "withholding"
        ? PAYROLL_SUB_ACCOUNTS.withholdingTax.name
        : item.category === "resident_tax"
          ? PAYROLL_SUB_ACCOUNTS.residentTax.name
          : PAYROLL_SUB_ACCOUNTS.socialInsurance.name;
    add("2300", sub, item.withheld);
    if (item.category === "social_insurance")
      add("2110", PAYROLL_SUB_ACCOUNTS.employerSocialInsurance.name, item.employer);
  }
  const unpaidAccruedPay = payouts
    .filter((row) => !row.journalEntryId && row.employeeIds.length === 1)
    .reduce((sum, row) => sum + row.amount, 0n);
  add("2100", PAYROLL_SUB_ACCOUNTS.pay.name, unpaidAccruedPay);
  const balance = new Map<string, Money>();
  for (const line of lines) {
    const name = line.subAccount?.name;
    if (!name) continue;
    const key = line.account.code + ":" + name;
    balance.set(
      key,
      (balance.get(key) ?? 0n) + (line.side === "credit" ? line.amount : -line.amount),
    );
  }
  const keys = new Set(
    [...expected.keys(), ...balance.keys()].filter((key) => {
      const [account, name] = key.split(":");
      return account !== "2300" || name !== PAYROLL_SUB_ACCOUNTS.employmentInsurance.name;
    }),
  );
  return [...keys]
    .map((key) => ({
      name: key.slice(key.indexOf(":") + 1),
      expected: expected.get(key) ?? 0n,
      balance: balance.get(key) ?? 0n,
      difference: (balance.get(key) ?? 0n) - (expected.get(key) ?? 0n),
    }))
    .filter((row) => row.difference !== 0n);
}

export interface MonthlyReviewItem {
  id: string;
  title: string;
  detail: string | null;
  date: CalendarDate | null;
  amount: Money | null;
  href: string;
}

export async function listMonthlyReviewItems(
  db: Db,
  kind: MonthlyReviewList,
  from: CalendarDate,
  to: CalendarDate,
  requestedPage: number,
): Promise<{ rows: MonthlyReviewItem[]; total: number; page: number; pageCount: number }> {
  const scope = reviewScopes(from, to);
  const total =
    kind === "statements"
      ? await db.walletTransaction.count({ where: scope.statements })
      : kind === "evidence"
        ? await db.document.count({ where: scope.evidence })
        : kind === "originals"
          ? await db.documentEmail.count({ where: scope.originals })
          : await db.expenseWait.count({ where: scope.waiting });
  const pageCount = Math.max(1, Math.ceil(total / MONTHLY_REVIEW_PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.trunc(requestedPage) || 1));
  const pagination = {
    skip: (page - 1) * MONTHLY_REVIEW_PAGE_SIZE,
    take: MONTHLY_REVIEW_PAGE_SIZE,
  };
  if (kind === "statements") {
    const rows = await db.walletTransaction.findMany({
      where: scope.statements,
      orderBy: [{ txnDate: "asc" }, { id: "asc" }],
      select: {
        id: true,
        txnDate: true,
        descriptionRaw: true,
        amount: true,
        wallet: { select: { id: true, name: true } },
      },
      ...pagination,
    });
    return {
      total,
      page,
      pageCount,
      rows: rows.map((row) => ({
        id: row.id,
        title: row.descriptionRaw,
        detail: row.wallet.name,
        date: fromDbDate(row.txnDate),
        amount: row.amount,
        href: `/actions/statements?${new URLSearchParams({ wallet: row.wallet.id, item: row.id }).toString()}`,
      })),
    };
  }
  if (kind === "evidence") {
    const rows = await db.document.findMany({
      where: scope.evidence,
      orderBy: [{ txnDate: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      select: {
        id: true,
        txnDate: true,
        note: true,
        originalName: true,
        kind: true,
        partnerName: true,
        amount: true,
      },
      ...pagination,
    });
    return {
      total,
      page,
      pageCount,
      rows: rows.map((row) => ({
        id: row.id,
        title: row.note || row.originalName || DOCUMENT_KIND_LABELS[row.kind],
        detail: row.partnerName,
        date: fromDbDateOrNull(row.txnDate),
        amount: row.amount,
        href: `/documents/${row.id}`,
      })),
    };
  }
  if (kind === "originals") {
    const rows = await db.documentEmail.findMany({
      where: scope.originals,
      orderBy: [{ originalDueDate: { sort: "asc", nulls: "last" } }, { documentId: "asc" }],
      select: {
        documentId: true,
        subject: true,
        originalDueDate: true,
        receivedOn: true,
        document: { select: { originalName: true, txnDate: true, amount: true } },
      },
      ...pagination,
    });
    return {
      total,
      page,
      pageCount,
      rows: rows.map((row) => ({
        id: row.documentId,
        title: row.subject ?? row.document.originalName ?? "原本待ちの証憑",
        detail: row.originalDueDate ? `取得期限 ${fromDbDate(row.originalDueDate)}` : null,
        date: fromDbDateOrNull(row.document.txnDate ?? row.receivedOn),
        amount: row.document.amount,
        href: `/books/evidence/${row.documentId}`,
      })),
    };
  }
  const rows = await db.expenseWait.findMany({
    where: scope.waiting,
    orderBy: [{ spentOn: "asc" }, { id: "asc" }],
    select: { id: true, spentOn: true, description: true, partnerName: true, amount: true },
    ...pagination,
  });
  return {
    total,
    page,
    pageCount,
    rows: rows.map((row) => ({
      id: row.id,
      title: row.description,
      detail: row.partnerName,
      date: fromDbDate(row.spentOn),
      amount: row.amount,
      href: `/expenses/waiting?id=${encodeURIComponent(row.id)}`,
    })),
  };
}

export interface MonthlyBookCheck extends BookCheckFinding {
  reason: string | null;
  fiscalYear?: { no: number; startDate: CalendarDate };
}

export interface MonthlyBookChecks {
  open: MonthlyBookCheck[];
  confirmed: MonthlyBookCheck[];
  hidden: BookCheckKind[];
}

export async function loadMonthlyBookChecks(
  db: Db,
  from: CalendarDate,
  to: CalendarDate,
  options: { payrollDetail?: boolean } = {},
): Promise<MonthlyBookChecks> {
  const fiscalYears = await db.fiscalYear.findMany({
    where: { startDate: { lte: toDbDate(to) } },
    orderBy: { startDate: "desc" },
    take: 2,
    select: { id: true, no: true, startDate: true, endDate: true, status: true },
  });
  const years = fiscalYears.map((row) => ({
    ...row,
    startDate: fromDbDate(row.startDate),
    endDate: fromDbDate(row.endDate),
  }));
  const [year, previous] = years;
  const ending = [year, previous].find(
    (item) => item && from <= item.endDate && item.endDate <= to,
  );
  const entries = await db.journalLine.findMany({
    where: {
      journalEntry: { entryDate: { lte: toDbDate(to) } },
      OR: [
        { account: { isCashLike: true } },
        { account: { code: { in: ["1350", "1360", "2300", "2400"] } } },
        {
          account: {
            name: { in: ["仮受金", "仮払金", "立替金", "預り金", "役員貸付金", "役員借入金"] },
          },
        },
        { journalEntry: { entryDate: { gte: toDbDate(from) } } },
      ],
    },
    select: {
      id: true,
      side: true,
      amount: true,
      partnerId: true,
      subAccountId: true,
      taxCategoryCode: true,
      account: {
        select: {
          id: true,
          code: true,
          name: true,
          isCashLike: true,
          defaultTaxCategoryCode: true,
        },
      },
      partner: {
        select: {
          invoiceRegistrationStatus: true,
          invoiceRegisteredOn: true,
          invoiceRegistrationEndedOn: true,
        },
      },
      subAccount: { select: { name: true } },
      journalEntry: {
        select: {
          ...payrollEntrySelect,
          entryDate: true,
          description: true,
          kind: true,
          status: true,
          reversal: { select: { entryDate: true } },
          replaces: { select: { entryDate: true }, orderBy: { entryDate: "asc" }, take: 1 },
        },
      },
    },
    orderBy: [
      { journalEntry: { entryDate: "asc" } },
      { journalEntry: { no: "asc" } },
      { lineNo: "asc" },
      { id: "asc" },
    ],
  });
  const labels = await payrollRedactions(
    db,
    entries.map((line) => line.journalEntry),
    options,
  );
  const findings = findBookChecks(
    entries.map((line) => ({
      id: line.id,
      entryId: line.journalEntry.id,
      kind: line.journalEntry.kind,
      inForce:
        line.journalEntry.kind !== "reversal" &&
        (line.journalEntry.status === "posted" ||
          Boolean(
            line.journalEntry.reversal && fromDbDate(line.journalEntry.reversal.entryDate) > to,
          )),
      date: fromDbDate(line.journalEntry.entryDate),
      description: labels.get(line.journalEntry.id) ?? line.journalEntry.description,
      side: line.side,
      amount: line.amount,
      cash:
        line.account.isCashLike &&
        (line.account.code === "1000" || line.account.name.includes("預金")),
      accountId: line.account.id,
      accountCode: line.account.code,
      accountName: line.account.name,
      subAccountId: line.subAccountId,
      subAccountName: line.subAccount?.name ?? null,
      partnerId: line.partnerId,
      registration: line.partner
        ? partnerRegistrationAt(line.partner, fromDbDate(line.journalEntry.entryDate))
        : "unknown",
      defaultTax: line.account.defaultTaxCategoryCode,
      tax: line.taxCategoryCode,
      replacesDate: fromDbDateOrNull(line.journalEntry.replaces[0]?.entryDate ?? null),
    })),
    from,
    to,
    {
      ...(year ? { year } : {}),
      ...(previous ? { previous } : {}),
      ...(ending ? { ending } : {}),
      today: todayInJapan(),
    },
  );
  const confirmations = await db.reviewCheck.findMany({
    where: { confirmed: true, target: { in: ["*", ...new Set(findings.map((item) => item.key))] } },
    select: { kind: true, target: true, reason: true },
  });
  const supplyIds = [
    ...new Set(
      findings.flatMap((item) => (item.kind === "supplies" && item.entryId ? [item.entryId] : [])),
    ),
  ];
  const kept = supplyIds.length
    ? await db.auditLog.findMany({
        where: { action: ASSET_EXPENSE_KEEP_ACTION, entityId: { in: supplyIds } },
        select: { entityId: true, reason: true },
      })
    : [];
  const retainedReasons = new Map(kept.map((row) => [row.entityId, row.reason]));
  const hidden = BOOK_CHECK_KINDS.filter((kind) =>
    confirmations.some((row) => row.kind === kind && row.target === "*"),
  );
  const confirmedReasons = new Map(
    confirmations.map((row) => [JSON.stringify([row.kind, row.target]), row.reason]),
  );
  const result: MonthlyBookChecks = { open: [], confirmed: [], hidden };
  for (const finding of findings) {
    const fiscalYear = years.find(
      (row) => row.startDate <= finding.date && finding.date <= row.endDate,
    );
    const datedFinding = {
      ...finding,
      ...(fiscalYear ? { fiscalYear: { no: fiscalYear.no, startDate: fiscalYear.startDate } } : {}),
    };
    const reason =
      confirmedReasons.get(JSON.stringify([finding.kind, finding.key])) ??
      (finding.kind === "supplies" && finding.entryId
        ? retainedReasons.get(finding.entryId)
        : null) ??
      null;
    if (reason !== null) result.confirmed.push({ ...datedFinding, reason });
    else if (!hidden.includes(finding.kind)) result.open.push({ ...datedFinding, reason });
  }
  return result;
}

export async function summarizeOpenBookChecks(db: Db, from: CalendarDate, to: CalendarDate) {
  const { open } = await loadMonthlyBookChecks(db, from, to);
  return { count: open.length, amount: open.reduce((sum, row) => sum + abs(row.amount), 0n) };
}

export async function saveMonthlyBookCheck(
  db: Db,
  input: {
    kind: BookCheckKind;
    target: string;
    reason: string | null;
    confirmed: boolean;
    from: CalendarDate;
    to: CalendarDate;
  },
  actor: string,
) {
  if (!BOOK_CHECK_KINDS.includes(input.kind))
    throw new SettingsError("点検の種類を選び直してください");
  return runInTransaction(db, async (tx) => {
    const { kind, target, confirmed, reason } = input;
    if (target !== "*") {
      const { open } = await loadMonthlyBookChecks(tx, input.from, input.to);
      if (!open.some((row) => row.kind === kind && row.key === target)) {
        throw new SettingsError("対象が変わりました。画面を読み込み直してください");
      }
      if (!confirmed || !reason?.trim())
        throw new SettingsError("問題なしとする理由を入力してください");
    }
    const identity = { kind, target };
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${JSON.stringify(identity)}))::text`;
    const where = { kind_target: identity };
    const before = await tx.reviewCheck.findUnique({ where });
    if (before?.confirmed === confirmed && before.reason === reason) return;
    const after = await tx.reviewCheck.upsert({
      where,
      create: { ...identity, confirmed, reason, actor },
      update: { confirmed, reason, actor },
    });
    await appendAuditLog(tx, {
      actor,
      action:
        target === "*"
          ? confirmed
            ? "review_check.hide"
            : "review_check.show"
          : "review_check.confirm",
      entity: "review_check",
      before,
      after,
      reason,
    });
  });
}
