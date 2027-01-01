import {
  expenseAllocation,
  expenseTaxGroups,
  prepaidAssetCode,
  prepaidTransfer,
  getTaxCategory,
  INPUT_TAX_ACCOUNT_CODE,
  OTHER_RECEIVABLE_CODE,
  PREPAID_EXPENSE_CODE,
  splitTaxInclusive,
  yearEndSourceId,
  type CalendarDate,
  type JournalEntryInput,
  type JournalLineInput,
  type Money,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import type { voidEntryInYearEnd } from "./closing";
import { fromDbDate, toDbDate } from "./dates";
import { linkDocument } from "./documents";
import { lockForReversal, replaceJournalEntry, storedTaxShare } from "./entries";
import { SettingsError } from "./errors";
import { accountBalanceThrough } from "./fixed-assets";
import { newId } from "./ids";
import {
  loadStoredEntry,
  postJournalEntryInTransaction,
  postJournalEntriesInTransaction,
  voidJournalEntryInTransaction,
  type ActorOptions,
  type StoredJournalEntry,
} from "./journal";
import type { FiscalYear } from "./prisma";
import { expenseScheduleSchema } from "./schemas/schedules";
import { loadTaxRules } from "./tax-rules";
import { runInTransaction, type Tx } from "./transaction";

type Schedule = z.output<typeof expenseScheduleSchema>;

async function accountsFor(db: Db) {
  const accounts = await db.account.findMany({
    select: { id: true, code: true, kind: true, isActive: true },
  });
  const byId = new Map(accounts.map((account) => [account.id, account]));
  function id(code: string) {
    const account = accounts.find((item) => item.code === code && item.isActive);
    if (!account) throw new SettingsError("前払費用の登録に必要な勘定科目を確認してください");
    return account.id;
  }
  return { byId, id };
}

export async function postExpensePayment(
  tx: Tx,
  year: FiscalYear,
  input: JournalEntryInput,
  schedules: readonly {
    schedule?: Schedule | undefined;
    accountId: string;
    taxCategoryCode: string;
    subAccountId?: string | null;
  }[],
  options: ActorOptions,
  original?: StoredJournalEntry,
) {
  const { byId, id } = await accountsFor(tx);
  const rules = original ? await loadTaxRules(tx) : [];
  const lines = input.lines.map((line) => ({ ...line }));
  const taxLines = lines.filter(
    (line) => byId.get(line.accountId)?.code === INPUT_TAX_ACCOUNT_CODE,
  );
  const details = original
    ? lines
    : lines.filter((line) => byId.get(line.accountId)?.code !== INPUT_TAX_ACCOUNT_CODE);
  const plans = [];
  const removedTax: Money[] = [];
  for (const [index, source] of schedules.entries()) {
    const { schedule } = source;
    if (!schedule) continue;
    const line = details[index];
    const category = getTaxCategory(source.taxCategoryCode);
    if (
      !line ||
      line.side !== "debit" ||
      byId.get(source.accountId)?.kind !== "expense" ||
      !byId.get(source.accountId)?.isActive ||
      !line.segmentId ||
      !category ||
      category.direction === "sales"
    )
      throw new SettingsError("按分する費用の行とセグメントを確認してください");
    const startMonth = toDbDate(`${schedule.startMonth}-01` as CalendarDate);
    if (!(await tx.taxCategory.count({ where: { code: source.taxCategoryCode, isActive: true } })))
      throw new SettingsError("有効な税区分を選んでください");
    if (
      source.subAccountId &&
      !(await tx.subAccount.count({
        where: { id: source.subAccountId, accountId: source.accountId, isActive: true },
      }))
    )
      throw new SettingsError("補助科目を確認してください");
    if (schedule.startMonth < input.entryDate.slice(0, 7))
      throw new SettingsError("開始月は支出月以降にしてください");
    const atPayment = category.kind === "taxable" && schedule.taxTiming === "at_payment";
    const assetAccountId = id(
      prepaidAssetCode(input.entryDate, fromDbDate(startMonth), schedule.months, atPayment),
    );
    const share =
      original && !atPayment && year.accountingMethod === "tax_exclusive"
        ? storedTaxShare({ ...line, taxCategory: category }, input.entryDate, rules)
        : 0n;
    if (share > 0n) removedTax.push(share);
    const amount = line.amount + share;
    const position = lines.indexOf(line);
    plans.push({
      position,
      data: {
        id: newId(),
        originalLineId: original?.lines[position]?.id ?? null,
        startMonth,
        months: schedule.months,
        accountId: source.accountId,
        subAccountId: source.subAccountId,
        assetAccountId,
        taxCategoryCode: source.taxCategoryCode,
        segmentId: line.segmentId,
        partnerId: line.partnerId,
        amount,
        taxTiming: atPayment ? "at_payment" : "monthly",
      },
    });
    lines[position] = {
      ...line,
      accountId: assetAccountId,
      subAccountId: null,
      amount,
      taxCategoryCode: atPayment ? line.taxCategoryCode : "na",
      taxAmount: atPayment ? line.taxAmount : 0n,
    };
  }
  if (!plans.length) throw new SettingsError("按分する費用を選んでください");
  if (original && year.accountingMethod === "tax_exclusive") {
    for (const side of ["debit", "credit"] as const) {
      const expected = input.lines.reduce((sum, line) => {
        const category = getTaxCategory(line.taxCategoryCode);
        if (line.side !== side || category?.direction !== "purchase") return sum;
        return sum + storedTaxShare({ ...line, taxCategory: category }, input.entryDate, rules);
      }, 0n);
      const actual = taxLines.reduce(
        (sum, line) => (line.side === side ? sum + line.amount : sum),
        0n,
      );
      if (expected !== actual) throw new SettingsError("仮払消費税の内訳を確認してください");
    }
    const debits = taxLines.filter((line) => line.side === "debit");
    for (const share of removedTax) {
      const exact = debits.find((line) => line.amount === share);
      if (exact) {
        exact.amount = 0n;
        continue;
      }
      let remaining = share;
      for (const line of debits) {
        const deduction = line.amount < remaining ? line.amount : remaining;
        line.amount -= deduction;
        remaining -= deduction;
        if (!remaining) break;
      }
      if (remaining) throw new SettingsError("仮払消費税の内訳を確認してください");
    }
  }
  const kept = lines.filter((line) => line.amount !== 0n);
  const entry = await postJournalEntryInTransaction(
    tx,
    { ...input, fiscalYearId: year.id, lines: kept },
    options,
  );
  for (const plan of plans) {
    const paymentLineId = entry.lines[kept.indexOf(lines[plan.position]!)]!.id;
    const after = await tx.expenseSchedule.create({ data: { ...plan.data, paymentLineId } });
    await appendAuditLog(tx, {
      ...options,
      action: "expense_schedule.create",
      entity: "expense_schedule",
      entityId: after.id,
      after,
    });
  }
  return entry;
}

const correctionSchema = z.object({
  lineNo: z.number().int().positive(),
  schedule: expenseScheduleSchema,
});

export async function attachExpenseSchedule(
  db: Db,
  entryId: string,
  input: z.input<typeof correctionSchema> | z.input<typeof correctionSchema>[],
  options: ActorOptions,
) {
  const selected = z
    .array(correctionSchema)
    .min(1)
    .parse(Array.isArray(input) ? input : [input]);
  const byLine = new Map(selected.map((item) => [item.lineNo, item.schedule]));
  if (byLine.size !== selected.length) throw new SettingsError("同じ費用の行が重複しています");
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE journal_entry_id = ${entryId} ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM manual_open_trade WHERE journal_entry_id = ${entryId} FOR UPDATE`;
    const trade = await tx.manualOpenTrade.findUnique({ where: { journalEntryId: entryId } });
    if (trade && (trade.direction !== "payable" || trade.cancelEntryId || trade.voidedAt))
      throw new SettingsError("有効な支出を選んでください");
    const target = await lockForReversal(
      tx,
      entryId,
      undefined,
      trade ? "manual_open_trade" : undefined,
    );
    if (await tx.expenseSchedule.count({ where: { paymentLine: { journalEntryId: entryId } } }))
      throw new SettingsError("期間按分を登録済みです");
    const original = await loadStoredEntry(tx, entryId);
    if (
      original.kind !== "normal" ||
      !["manual", "wallet_txn"].includes(original.sourceKind) ||
      target.date !== original.entryDate ||
      selected.some((item) => !original.lines[item.lineNo - 1]) ||
      (await tx.expenseWait.count({ where: { journalEntryId: entryId } }))
    )
      throw new SettingsError("締めていない支出の取引を選んでください");
    if (await tx.depositAllocation.count({ where: { journalEntryId: entryId, cancelledAt: null } }))
      throw new SettingsError("入金照合を先に取り消してください");
    const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: original.fiscalYearId } });
    const schedules = original.lines.map((line) => ({
      ...line,
      schedule: byLine.get(line.lineNo),
    }));
    const result = await replaceJournalEntry(tx, entryId, target.date, "期間按分", options, () =>
      postExpensePayment(tx, year, original, schedules, options, original),
    );
    const replacement = result.replacement;
    if (trade) {
      await tx.manualOpenTrade.update({
        where: { id: trade.id },
        data: { journalEntryId: replacement.id },
      });
      await appendAuditLog(tx, {
        ...options,
        action: "manual_open_trade.correct",
        entity: "manual_open_trade",
        entityId: trade.id,
        before: { journalEntryId: entryId },
        after: { journalEntryId: replacement.id },
        reason: "期間按分",
      });
    }
    const links = await tx.documentLink.findMany({
      where: { journalEntryId: entryId, document: { status: { not: "voided" } } },
    });
    for (const link of links)
      await linkDocument(
        tx,
        { kind: "journal_entry", id: replacement.id, documentId: link.documentId },
        options,
      );
    const wallets = await tx.walletTransaction.findMany({
      where: { journalEntryId: entryId, cancelledAt: null },
    });
    for (const wallet of wallets) {
      await tx.walletTransaction.update({
        where: { id: wallet.id },
        data: { journalEntryId: replacement.id },
      });
      await appendAuditLog(tx, {
        ...options,
        action: "wallet_transaction.correct",
        entity: "wallet_transaction",
        entityId: wallet.id,
        before: { journalEntryId: entryId },
        after: { journalEntryId: replacement.id },
        reason: "期間按分",
      });
    }
    return result;
  });
}

export async function loadExpenseSchedules(db: Db, date: CalendarDate) {
  const schedules = await db.expenseSchedule.findMany({
    where: {
      paymentLine: { journalEntry: { status: "posted", entryDate: { lte: toDbDate(date) } } },
    },
    include: {
      paymentLine: {
        select: {
          description: true,
          journalEntry: { select: { description: true, entryDate: true } },
        },
      },
      assetAccount: { select: { code: true } },
      partner: { select: { name: true } },
      postings: {
        where: { journalEntry: { status: "posted" } },
        include: { journalEntry: { select: { entryDate: true } } },
      },
    },
    orderBy: [{ startMonth: "asc" }, { id: "asc" }],
  });
  if (!schedules.length) return null;
  const years = await db.fiscalYear.findMany({
    where: { startDate: { lte: toDbDate(date) } },
    orderBy: { endDate: "asc" },
    select: { endDate: true },
  });
  const ends = years.map((year) => fromDbDate(year.endDate));
  const yearEnd = ends.includes(date);
  const rows = schedules.map((schedule) => {
    const paymentDate = fromDbDate(schedule.paymentLine.journalEntry.entryDate);
    const period = {
      amount: schedule.amount,
      months: schedule.months,
      startMonth: fromDbDate(schedule.startMonth),
    };
    const postings = schedule.postings.map((posting) => ({
      ...posting,
      day: fromDbDate(posting.journalEntry.entryDate),
    }));
    function balance(day: CalendarDate, atEnd: boolean) {
      let posted = 0n;
      let long = schedule.assetAccount.code === "1800" ? schedule.amount : 0n;
      let cancelled = false;
      let current = 0n;
      let refund = 0n;
      let transfer = 0n;
      let previous = 0;
      for (const posting of postings) {
        if (posting.day > day) continue;
        long -= posting.longAmount;
        if (posting.kind === "transfer") {
          if (posting.day === day) transfer += posting.amount;
          continue;
        }
        posted += posting.amount;
        if (posting.day === day) {
          if (posting.kind === "refund") refund += posting.amount;
          else current += posting.amount;
        }
        if (posting.kind !== "monthly") cancelled = true;
        if (posting.day < day)
          previous = Math.max(previous, expenseAllocation(period, posting.day, 0n).elapsed);
      }
      const remaining = schedule.amount - posted;
      const allocation = expenseAllocation(period, day, posted);
      const short = remaining - long;
      const amount = remaining > 0n ? allocation.amount : 0n;
      const shortAfter = short > amount ? short - amount : 0n;
      const move =
        atEnd && remaining > amount
          ? prepaidTransfer(period, day, posted + amount, shortAfter)
          : 0n;
      return {
        remaining,
        long,
        short,
        amount,
        move,
        current,
        refund,
        transfer,
        cancelled,
        previous,
        endMonth: allocation.endMonth,
        months: allocation.elapsed - previous,
        cumulative: allocation.cumulative,
      };
    }
    const state = balance(date, yearEnd);
    const missing = ends.find((end) => {
      if (end >= date || end < paymentDate) return false;
      const prior = balance(end, true);
      return prior.amount > 0n || prior.move > 0n;
    });
    return {
      ...state,
      scheduleId: schedule.id,
      name: schedule.paymentLine.description || schedule.paymentLine.journalEntry.description,
      partner: schedule.partner?.name ?? null,
      total: schedule.amount,
      later: postings.some((posting) => posting.day > date),
      missingMonth: missing?.slice(0, 7) ?? null,
      paymentMonth: paymentDate.slice(0, 7),
      partnerId: schedule.partnerId,
      startMonth: period.startMonth.slice(0, 7),
      monthsTotal: schedule.months,
    };
  });
  const accounts = await db.account.findMany({
    where: { code: { in: [PREPAID_EXPENSE_CODE, "1800"] } },
    select: { id: true, code: true },
  });
  const balances = await Promise.all(
    accounts.map(async (account) => {
      const ledger = await accountBalanceThrough(db, account.id, date);
      const scheduled = rows.reduce(
        (sum, row) => sum + (account.code === PREPAID_EXPENSE_CODE ? row.short : row.long),
        0n,
      );
      return { code: account.code, ledger, scheduled, difference: ledger - scheduled };
    }),
  );
  const partners = rows.some((row) => !row.partnerId && row.remaining > 0n)
    ? await db.partner.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      })
    : [];
  const proposals = rows.filter((row) => row.amount > 0n || row.move > 0n);
  const registered = rows.filter((row) => row.current || row.refund || row.transfer);
  const eligible = proposals.filter((row) => !row.later && !row.transfer);
  const missingMonth =
    rows
      .filter((row) => !row.later && row.remaining > 0n)
      .flatMap((row) => row.missingMonth ?? [])
      .sort()[0] ?? null;
  return {
    rows,
    balances,
    later: registered.some((row) => row.later),
    posted: registered.length > 0,
    registered,
    proposals,
    eligible,
    missingMonth,
    partners,
    total: rows.reduce((sum, row) => sum + row.current + row.amount, 0n),
    refund: rows.reduce((sum, row) => sum + row.refund, 0n),
    transfer: rows.reduce((sum, row) => sum + row.transfer, 0n),
    move: rows.reduce((sum, row) => sum + row.move, 0n),
  };
}

function requirePriorMonth(month: string | null) {
  if (month) throw new SettingsError(`${month} の前払費用を先に登録してください`);
}

type Expenses = NonNullable<Awaited<ReturnType<typeof loadExpenseSchedules>>>;
type Row = Expenses["rows"][number];
type Posting = "monthly" | "expense" | "refund" | "transfer";

async function recordPosting(
  tx: Tx,
  row: Row,
  journalEntryId: string,
  kind: Posting,
  amount: Money,
  longAmount: Money,
  options: ActorOptions,
) {
  const posting = await tx.expenseSchedulePosting.create({
    data: { scheduleId: row.scheduleId, journalEntryId, kind, amount, longAmount },
  });
  const status =
    kind === "transfer"
      ? "active"
      : kind !== "monthly"
        ? "cancelled"
        : amount === row.remaining
          ? "completed"
          : "active";
  await tx.expenseSchedule.update({ where: { id: row.scheduleId }, data: { status } });
  await appendAuditLog(tx, {
    ...options,
    action: "expense_schedule.post",
    entity: "expense_schedule",
    entityId: row.scheduleId,
    after: { posting, status },
  });
}

async function lockSchedules(tx: Tx, date: CalendarDate) {
  await tx.$queryRaw`SELECT id FROM expense_schedule ORDER BY id FOR UPDATE`;
  const data = await loadExpenseSchedules(tx, date);
  if (!data) throw new SettingsError("前払費用がありません");
  return data;
}

const confirmation = z.array(
  z.object({
    scheduleId: z.string(),
    amount: z.bigint().nonnegative(),
    move: z.bigint().nonnegative().optional(),
  }),
);
type Confirmed = z.input<typeof confirmation>;

export async function postExpenseAllocations(
  tx: Tx,
  year: FiscalYear,
  date: CalendarDate,
  options: ActorOptions,
  confirmed?: Confirmed,
  cancel?: { scheduleId: string; kind: "expense" | "refund"; partnerId?: string },
) {
  confirmed = confirmation.optional().parse(confirmed);
  const data = await lockSchedules(tx, date);
  const rows = cancel
    ? data.rows.filter((row) => row.scheduleId === cancel.scheduleId)
    : data.eligible;
  if (cancel) {
    const row = rows[0];
    if (row?.later) throw new SettingsError("後の月の前払費用を先に取り消してください");
    if (row?.transfer) throw new SettingsError("前払費用振替を先に取り消してください");
    requirePriorMonth(row?.missingMonth ?? null);
    if (!row || row.remaining <= row.amount || row.paymentMonth > date.slice(0, 7))
      throw new SettingsError("解約月と残額を確認してください");
  } else {
    requirePriorMonth(data.missingMonth);
    if (!rows.length && data.proposals.some((row) => row.transfer))
      throw new SettingsError("前払費用振替を先に取り消してください");
    if (!rows.length && data.proposals.length)
      throw new SettingsError("後の月の前払費用を先に取り消してください");
    if (!rows.length)
      throw new SettingsError(data.posted ? "登録済みです" : "登録するものはありません");
    if (
      confirmed &&
      (confirmed.length !== rows.length ||
        rows.some(
          (row) =>
            !confirmed.some(
              (item) =>
                item.scheduleId === row.scheduleId &&
                item.amount === row.amount &&
                (item.move === undefined || item.move === row.move),
            ),
        ))
    )
      throw new SettingsError("按分額が変わりました。画面を読み込み直してください");
  }
  const { id } = await accountsFor(tx);
  const rules = await loadTaxRules(tx);
  const schedules = await tx.expenseSchedule.findMany({
    where: { id: { in: rows.map((row) => row.scheduleId) } },
  });
  const inputs: JournalEntryInput[] = [];
  const postings: {
    row: Row;
    kind: Posting;
    amount: Money;
    longAmount: Money;
    remaining: Money;
    partnerId: string | null;
  }[] = [];
  for (const row of rows) {
    const schedule = schedules.find((item) => item.id === row.scheduleId)!;
    const partnerId = schedule.partnerId ?? cancel?.partnerId ?? null;
    if (
      cancel?.kind === "refund" &&
      (!partnerId || !(await tx.partner.count({ where: { id: partnerId, isActive: true } })))
    )
      throw new SettingsError("返金元の取引先を選んでください");
    const expenses = cancel ? (["monthly", cancel.kind] as const) : (["monthly"] as const);
    let short = row.short;
    let remaining = row.remaining;
    for (const kind of expenses) {
      const amount = kind === "monthly" ? row.amount : remaining;
      if (!amount) continue;
      const refund = kind === "refund";
      const code = refund || schedule.taxTiming === "at_payment" ? "na" : schedule.taxCategoryCode;
      const exempt = year.consumptionTax === "exempt";
      const tax = {
        accountingMethod: exempt ? ("tax_inclusive" as const) : year.accountingMethod,
        taxRules: rules,
        exempt,
      };
      const groups =
        kind === "monthly"
          ? expenseTaxGroups(
              {
                startMonth: fromDbDate(schedule.startMonth),
                months: schedule.months,
                amount: schedule.amount,
              },
              date,
              row.previous,
              code,
              tax,
            )
          : [{ date, taxCategoryCode: code, splits: [splitTaxInclusive(amount, code, date, tax)] }];
      const plain = { taxCategoryCode: "na", taxAmount: 0n, partnerId };
      let allocated = 0n;
      for (const group of groups) {
        if (year.lockedThrough && group.date <= fromDbDate(year.lockedThrough))
          throw new SettingsError(`${group.date.slice(0, 7)} の締めを戻してから登録してください`);
        const lines: JournalLineInput[] = group.splits.map((split) => ({
          ...plain,
          side: "debit",
          accountId: refund ? id(OTHER_RECEIVABLE_CODE) : schedule.accountId,
          subAccountId: refund ? null : schedule.subAccountId,
          segmentId: refund ? null : schedule.segmentId,
          amount: split.amount,
          taxCategoryCode: group.taxCategoryCode,
          taxAmount: split.taxAmount,
        }));
        const taxAmount = group.splits.reduce((sum, split) => sum + split.taxLineAmount, 0n);
        if (taxAmount)
          lines.push({
            ...plain,
            partnerId: null,
            side: "debit",
            accountId: id(INPUT_TAX_ACCOUNT_CODE),
            amount: taxAmount,
          });
        const gross = group.splits.reduce((sum, split) => sum + split.amount, taxAmount);
        const longAmount = gross > short ? gross - short : 0n;
        if (gross > longAmount)
          lines.push({
            ...plain,
            side: "credit",
            accountId: id(PREPAID_EXPENSE_CODE),
            amount: gross - longAmount,
          });
        if (longAmount)
          lines.push({ ...plain, side: "credit", accountId: id("1800"), amount: longAmount });
        short -= gross - longAmount;
        allocated += gross;
        inputs.push({
          entryDate: group.date,
          kind: year.status === "closing" ? "adjusting" : "normal",
          sourceKind: "year_end",
          sourceId: yearEndSourceId("prepaid", year.id, schedule.id),
          description:
            `${refund ? "解約返金" : kind === "expense" ? "解約費用" : "前払費用"} ${row.name}`.slice(
              0,
              200,
            ),
          lines,
        });
        postings.push({ row, kind, amount: gross, longAmount, remaining, partnerId });
        remaining -= gross;
      }
      if (allocated !== amount) throw new SettingsError("前払費用の登録済み額を確認してください");
    }
  }
  const entries = await postJournalEntriesInTransaction(tx, year, inputs, options.actor);
  for (const [index, posting] of postings.entries()) {
    const { row, amount, kind, longAmount, partnerId } = posting;
    const entry = entries[index]!;
    await recordPosting(
      tx,
      { ...row, remaining: posting.remaining },
      entry.id,
      kind,
      amount,
      longAmount,
      options,
    );
    if (kind === "refund") {
      const trade = await tx.manualOpenTrade.create({
        data: {
          id: newId(),
          direction: "receivable",
          journalEntryId: entry.id,
          partnerId: partnerId!,
          accountId: id(OTHER_RECEIVABLE_CODE),
          amount,
          balance: amount,
          dueDate: toDbDate(date),
        },
      });
      await appendAuditLog(tx, {
        ...options,
        action: "manual_open_trade.create",
        entity: "manual_open_trade",
        entityId: trade.id,
        after: trade,
      });
    }
  }
  const move = cancel ? 0n : rows.reduce((sum, row) => sum + row.move, 0n);
  if (!move) return entries;
  const entry = await postJournalEntryInTransaction(
    tx,
    {
      fiscalYearId: year.id,
      entryDate: date,
      kind: year.status === "closing" ? "adjusting" : "normal",
      sourceKind: "year_end",
      sourceId: yearEndSourceId("prepaid_transfer", year.id),
      description: "長期前払費用の振替",
      lines: [
        {
          side: "debit",
          accountId: id(PREPAID_EXPENSE_CODE),
          amount: move,
          taxCategoryCode: "na",
          taxAmount: 0n,
        },
        {
          side: "credit",
          accountId: id("1800"),
          amount: move,
          taxCategoryCode: "na",
          taxAmount: 0n,
        },
      ],
    },
    options,
  );
  for (const row of rows)
    if (row.move) await recordPosting(tx, row, entry.id, "transfer", row.move, row.move, options);
  return [...entries, entry];
}

// 入金と同じ順序で、会計期間を取る前に返金の未収取引を確保する。
export async function lockRefundTrades(tx: Tx, date: CalendarDate) {
  const trades = await tx.$queryRaw<{ id: string }[]>`
    SELECT trade.id FROM manual_open_trade trade
    JOIN journal_entry entry ON entry.id = trade.journal_entry_id
    JOIN expense_schedule_posting posting ON posting.journal_entry_id = entry.id
    WHERE entry.entry_date = ${toDbDate(date)} AND entry.status = 'posted' AND posting.kind = 'refund'
    ORDER BY trade.id FOR UPDATE OF trade`;
  return new Set(trades.map((trade) => trade.id));
}

export async function voidExpenseAllocations(
  tx: Tx,
  date: CalendarDate,
  reason: string,
  options: ActorOptions,
  lockedTrades: Set<string>,
  voidEntry: typeof voidEntryInYearEnd = voidJournalEntryInTransaction,
) {
  const data = await lockSchedules(tx, date);
  if (data.later) throw new SettingsError("後の月の前払費用を先に取り消してください");
  const entries = await tx.journalEntry.findMany({
    where: {
      entryDate: toDbDate(date),
      status: "posted",
      expensePostings: {
        some: {},
      },
    },
    include: { expensePostings: true, manualOpenTrade: true },
    orderBy: { no: "desc" },
  });
  if (!entries.length) throw new SettingsError("登録済みの仕訳がありません");
  for (const entry of entries) {
    const trade = entry.manualOpenTrade;
    if (
      entry.expensePostings.some((posting) => posting.kind === "refund") &&
      (!trade ||
        !lockedTrades.has(trade.id) ||
        trade.cancelEntryId ||
        trade.voidedAt ||
        trade.balance !== trade.amount)
    )
      throw new SettingsError("返金の入金を先に取り消してください");
  }
  for (const entry of entries) {
    const trade = entry.manualOpenTrade;
    const { reversal } = await voidEntry(tx, entry.id, {
      ...options,
      reason,
      monthlyAdjustment: true,
    });
    if (trade) {
      const after = await tx.manualOpenTrade.update({
        where: { id: trade.id },
        data: { balance: 0n, cancelEntryId: reversal.id },
      });
      await appendAuditLog(tx, {
        ...options,
        action: "manual_open_trade.cancel",
        entity: "manual_open_trade",
        entityId: trade.id,
        before: trade,
        after,
        reason,
      });
    }
    for (const posting of entry.expensePostings) {
      const after = await tx.expenseSchedule.update({
        where: { id: posting.scheduleId },
        data: { status: "active" },
      });
      await appendAuditLog(tx, {
        ...options,
        action: "expense_schedule.void",
        entity: "expense_schedule",
        entityId: after.id,
        after,
        reason,
      });
    }
  }
}
