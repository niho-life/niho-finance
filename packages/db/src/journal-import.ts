import { features } from "./features";
import {
  accountKey,
  convertSourceEntries,
  parseJournalFile,
  parseSourceTaxName,
  parseTrialBalanceFile,
  reconcile,
  sha256Hex,
  suggestAccountMapping,
  type AccountMapping,
  type SourceAccount,
  type SourceLine,
  type TrialBalanceColumns,
  type JournalMapping,
  type SourceTrialBalanceRow,
} from "@niho-finance/importers";
import {
  CORPORATE_SEGMENT_CODE,
  INPUT_TAX_ACCOUNT_CODE,
  OUTPUT_TAX_ACCOUNT_CODE,
  displayDate,
  isFoundingYear,
  normalSide,
  type AccountKind,
  type AccountGroup,
  type CalendarDate,
  type TaxCategoryCode,
  type AccountRef,
} from "@niho-finance/ledger";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { assertNoCarriedTrades } from "./carried-trades";
import { lockCarriedPeriod } from "./imports";
import {
  insertChunks,
  postJournalEntriesInTransaction,
  postJournalEntryInTransaction,
  toStoredEntry,
  voidJournalEntriesInTransaction,
  type ActorOptions,
} from "./journal";
import {
  buildOpeningLines,
  currentOpening,
  openingYear,
  type OpeningBalanceLine,
} from "./opening-balance";
import type { FiscalYear, JournalImport } from "./prisma";
import { toFiscalYearContext } from "./fiscal-year-read";
import {
  accountCreateSchema,
  partnerCreateSchema,
  subAccountCreateSchema,
} from "./schemas/settings";
import { requiredDate, requiredText } from "./schemas/fields";
import { createAccount, createPartner, createSubAccount } from "./settings";
import { requireCompanyRow } from "./settings-read";
import { loadTaxRules } from "./tax-rules";
import { lockSettings, type Tx } from "./transaction";

export const MAX_JOURNAL_IMPORT_ENTRIES = 5000;
const CHANGED = "帳簿が変わりました。もう一度照合してください";
const options = { maxWait: 10000, timeout: 50000 };

export interface JournalImportFile {
  fileName: string;
  bytes: Uint8Array | string;
}
export interface JournalImportInput {
  file: JournalImportFile;
  throughDate: CalendarDate;
  trialBalances?: (JournalImportFile & {
    columns?: Partial<TrialBalanceColumns>;
    excludedRows?: number[];
  })[];
  mapping?: Partial<JournalMapping>;
  createAccounts?: { account: string; code: string; kind: AccountKind; group: AccountGroup }[];
  createSubAccounts?: (SourceAccount & { accountId?: string })[];
  /** 取引先 of the file to add to the book, by name. */
  createPartners?: string[];
  differenceReason?: string;
}
interface Name {
  type: "account" | "department" | "partner" | "tax";
  name: string;
  count: number;
  source?: SourceAccount;
  suggestion?: string;
}
type Account = AccountRef & { name: string; isActive: boolean };
type Sub = {
  id: string;
  accountId: string;
  name: string;
  partnerId: string | null;
  isActive: boolean;
};
type Named = { id: string; name: string };
type Masters = {
  accounts: Account[];
  subs: Sub[];
  segments: Named[];
  partners: Named[];
  taxes: { code: string; name: string }[];
};

async function loadBook(db: Db, year: FiscalYear, date: Date) {
  // The entries of a founding year (資本金の払込 …) are movements, not balances carried from before.
  const founding = isFoundingYear(
    { no: year.no, startDate: fromDbDate(year.startDate) },
    fromDbDate((await requireCompanyRow(db)).foundedOn),
  );
  const opening = founding ? null : await currentOpening(db, year);
  const [
    entryCount,
    existing,
    overlapping,
    registered,
    accounts,
    subs,
    segments,
    partners,
    taxes,
    taxRules,
    nihoAppLinks,
  ] = await Promise.all([
    db.journalEntry.count({ where: { fiscalYearId: year.id } }),
    db.journalEntry.count({
      where: {
        fiscalYearId: year.id,
        entryDate: { lte: date },
        status: "posted",
        kind: { not: "reversal" },
        ...(opening ? { id: { not: opening.id } } : {}),
      },
    }),
    db.walletTransaction.findMany({
      // Ignored and cancelled lines do not block the cutover.
      where: {
        cancelledAt: null,
        txnDate: { gte: year.startDate, lte: date },
        status: { not: "ignored" },
      },
      select: { id: true },
    }),
    db.journalImport.findFirst({ where: { status: "registered" } }),
    db.account.findMany({
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true, kind: true, isActive: true, updatedAt: true },
    }),
    db.subAccount.findMany({
      orderBy: { id: "asc" },
      select: {
        id: true,
        accountId: true,
        name: true,
        partnerId: true,
        isActive: true,
        updatedAt: true,
      },
    }),
    db.segment.findMany({
      where: { isActive: true },
      orderBy: { id: "asc" },
      select: { id: true, name: true, code: true },
    }),
    db.partner.findMany({
      where: { isActive: true, mergedIntoId: null },
      orderBy: { id: "asc" },
      select: { id: true, name: true },
    }),
    db.taxCategory.findMany({
      where: { isActive: true },
      orderBy: { code: "asc" },
      select: { code: true, name: true },
    }),
    loadTaxRules(db),
    db.nihoAppWalletLink.count(),
  ]);
  // Tax rules have no updatedAt. Include their effective values, including enabled.
  const basis = sha256Hex(
    JSON.stringify([
      year.id,
      toFiscalYearContext(year),
      year.nextEntryNo,
      opening?.id,
      entryCount,
      accounts,
      subs,
      segments,
      partners,
      taxes,
      taxRules,
    ]),
  ).slice(0, 24);
  return {
    basis,
    founding,
    opening,
    nihoAppLinks,
    existing,
    overlapping,
    registered,
    accounts,
    subs,
    segments,
    partners,
    taxes,
    taxRules,
  };
}

function resolveMapping(
  input: JournalImportInput,
  masters: Masters,
  entries: ReturnType<typeof parseJournalFile>["entries"],
  tables: SourceTrialBalanceRow[][],
) {
  const { accounts, subs, segments, partners, taxes } = masters;
  const choices = input.mapping ?? {};
  const names = new Map<string, Name>();
  function count(type: Name["type"], name: string, seen: Set<string>, source?: SourceAccount) {
    const key = JSON.stringify([type, source ? accountKey(source) : name]);
    const item = names.get(key) ?? { type, name, count: 0, source };
    if (!seen.has(key)) item.count++;
    names.set(key, item);
    seen.add(key);
  }
  function account(source: SourceAccount, seen: Set<string>) {
    count("account", [source.account, source.subAccount].filter(Boolean).join(" / "), seen, {
      account: source.account,
      subAccount: source.subAccount ?? null,
    });
  }
  const taxCodes = new Map<string, TaxCategoryCode>();
  for (const entry of entries) {
    const seen = new Set<string>();
    for (const line of [...entry.debits, ...entry.credits]) {
      account(line, seen);
      if (line.department) count("department", line.department, seen);
      if (line.partner) count("partner", line.partner, seen);
      const parsed = parseSourceTaxName(line.taxName, "debit");
      if ("code" in parsed) taxCodes.set(line.taxName, parsed.code);
      if (line.taxName) count("tax", line.taxName, seen);
    }
  }
  for (const row of tables.flat()) {
    if (!row.isTotal && (row.opening || row.debit || row.credit || row.closing))
      account(row, new Set());
  }
  const missing: Name[] = [],
    automatic: Name[] = [];
  const mapping = {
    accounts: [] as AccountMapping[],
    departments: new Map<string, string>(),
    partners: new Map<string, string>(),
    taxes: new Map<string, TaxCategoryCode>(),
  };
  const suggestions = new Map(
    suggestAccountMapping(
      [...names.values()].flatMap((n) => (n.source ? [n.source] : [])),
      accounts,
      subs,
    ).map((a) => [accountKey(a), a]),
  );
  const selected = new Map(choices.accounts?.map((a) => [accountKey(a), a]));
  const validAccounts = new Map(accounts.filter((a) => a.isActive).map((a) => [a.id, a]));
  const validSubs = new Map(subs.filter((a) => a.isActive).map((a) => [a.id, a]));
  const named = { department: segments, partner: partners };
  for (const item of names.values()) {
    const { type, name, source } = item;
    if (source) {
      const key = accountKey(source);
      const choice = selected.get(key);
      const target = choice ?? suggestions.get(key);
      const a = target && validAccounts.get(target.accountId);
      const sub = target?.subAccountId ? validSubs.get(target.subAccountId) : undefined;
      const partnerId = target?.partnerId ?? sub?.partnerId ?? null;
      if (
        !a ||
        !target ||
        (target.subAccountId && sub?.accountId !== a.id) ||
        (partnerId && !partners.some((p) => p.id === partnerId))
      ) {
        const suggestion = suggestAccountMapping([{ account: source.account }], accounts, [])[0];
        missing.push({
          ...item,
          suggestion: suggestion && validAccounts.get(suggestion.accountId)?.name,
        });
        continue;
      }
      mapping.accounts.push({
        ...source,
        accountId: a.id,
        subAccountId: sub?.id ?? null,
        partnerId,
      });
      if (!choice)
        automatic.push({ ...item, suggestion: [a.name, sub?.name].filter(Boolean).join(" / ") });
    } else if (type === "tax") {
      const chosen = choices.taxes?.get(name);
      const code = chosen ?? taxCodes.get(name);
      const tax = taxes.find((t) => t.code === code);
      if (!tax || !code) missing.push(item);
      else {
        mapping.taxes.set(name, code);
        if (!chosen) automatic.push({ ...item, suggestion: tax.name });
      }
    } else if (type === "department" || type === "partner") {
      const items = named[type];
      const chosen = (type === "partner" ? choices.partners : choices.departments)?.get(name);
      const matches = items.filter((a) => (chosen ? a.id === chosen : a.name === name));
      if (matches.length !== 1) missing.push(item);
      else {
        (type === "partner" ? mapping.partners : mapping.departments).set(name, matches[0]!.id);
        if (!chosen) automatic.push({ ...item, suggestion: matches[0]!.name });
      }
    }
  }
  return { mapping, missing, automatic };
}

async function prepareAccounts(
  db: Db,
  input: JournalImportInput,
  masters: Masters,
  actor?: ActorOptions,
) {
  const accounts = [...masters.accounts],
    subs = [...masters.subs],
    partners = [...masters.partners];
  const created = new Map<string, string>();
  const choices = new Map(input.mapping?.accounts?.map((a) => [accountKey(a), a]));
  for (const { account, ...fields } of input.createAccounts ?? []) {
    const data = accountCreateSchema.parse({ ...fields, name: account });
    if (accounts.some((a) => a.code === data.code) || created.has(account))
      throw new SettingsError("科目の番号と名前を確認してください");
    const id = actor ? (await createAccount(db, data, actor)).id : newId();
    accounts.push({ ...data, id, isActive: true });
    created.set(account, id);
    choices.set(accountKey({ account }), { account, accountId: id });
  }
  for (const source of input.createSubAccounts ?? []) {
    const accountId = created.get(source.account) ?? source.accountId;
    if (source.accountId && source.accountId !== accountId)
      throw new SettingsError(
        `「${source.account}」の補助科目は、同じ勘定科目に対応させてください`,
      );
    const data = subAccountCreateSchema.parse({ accountId, name: source.subAccount });
    if (
      !accounts.some((a) => a.id === data.accountId && a.isActive) ||
      subs.some((s) => s.name === data.name && s.accountId === data.accountId)
    )
      throw new SettingsError("補助科目の名前と勘定科目を確認してください");
    const id = actor ? (await createSubAccount(db, data, actor)).id : newId();
    subs.push({ ...data, id, isActive: true, partnerId: null });
    choices.set(accountKey(source), {
      account: source.account,
      subAccount: source.subAccount,
      accountId: data.accountId,
      subAccountId: id,
    });
  }
  const chosenPartners = new Map(input.mapping?.partners);
  for (const name of new Set(input.createPartners)) {
    // 顧客 or 仕入先 is not in the file.
    const data = partnerCreateSchema.parse({ name, kind: "both" });
    if (partners.some((p) => p.name === data.name))
      throw new SettingsError(`取引先「${data.name}」はすでにあります`);
    const id = actor ? (await createPartner(db, data, actor)).id : newId();
    partners.push({ id, name: data.name });
    chosenPartners.set(name, id);
  }
  return {
    masters: { ...masters, accounts, subs, partners },
    input: {
      ...input,
      mapping: { ...input.mapping, accounts: [...choices.values()], partners: chosenPartners },
    },
  };
}

function resultHasAmbiguousMapping(mapping: JournalMapping) {
  const targets = new Map<string, string>();
  for (const { account, accountId } of mapping.accounts) {
    const previous = targets.get(account);
    if (previous && previous !== accountId) return true;
    targets.set(account, accountId);
  }
  return false;
}
function openingRows(
  tables: SourceTrialBalanceRow[][],
  mapping: JournalMapping,
  accounts: Map<string, Account>,
) {
  const targets = new Map(mapping.accounts.map((a) => [accountKey(a), a]));
  const amounts = new Map<string, { target: AccountMapping; amount: bigint }>();
  for (const row of tables.flat()) {
    const target = targets.get(accountKey(row));
    if (!target || row.isTotal || !row.opening) continue;
    const key = JSON.stringify([target.accountId, target.subAccountId, target.partnerId]);
    amounts.set(key, { target, amount: (amounts.get(key)?.amount ?? 0n) + row.opening });
  }
  const rows: OpeningBalanceLine[] = [];
  for (const { target, amount } of amounts.values()) {
    if (!amount) continue;
    const side = normalSide(accounts.get(target.accountId)!.kind);
    rows.push({
      accountId: target.accountId,
      subAccountId: target.subAccountId,
      partnerId: target.partnerId,
      side: amount > 0n ? side : side === "debit" ? "credit" : "debit",
      amount: amount > 0n ? amount : -amount,
    });
  }
  return rows;
}
function signedOpening(rows: readonly OpeningBalanceLine[], accounts: Map<string, Account>) {
  return rows.map((row) => ({
    accountId: row.accountId,
    subAccountId: row.subAccountId,
    partnerId: row.partnerId,
    amount: normalSide(accounts.get(row.accountId)!.kind) === row.side ? row.amount : -row.amount,
  }));
}

/**
 * Whether the file books the consumption tax on lines of its own (税抜経理). Amounts written with the
 * tax (「内10%」) say nothing: 税抜経理 books are entered that way too, and the recorded tax splits them.
 */
function booksTaxApart(
  lines: SourceLine[],
  mapping: JournalMapping,
  context: { inputTaxAccountId: string; outputTaxAccountId: string },
) {
  const ids = new Map(mapping.accounts.map((a) => [accountKey(a), a.accountId]));
  return lines.some((line) => {
    const id = ids.get(accountKey(line));
    const tax = parseSourceTaxName(line.taxName, "debit");
    return (
      id === context.inputTaxAccountId ||
      id === context.outputTaxAccountId ||
      ("input" in tax && tax.input === "separate")
    );
  });
}

type Totals = { opening: bigint; debit: bigint; credit: bigint; closing: bigint };
type ComparisonRow = {
  account: string;
  old: Totals;
  book: Totals;
  difference: Totals;
  different: boolean;
  /** Below the row of its account; the amounts that say something. */
  detail?: (keyof Totals)[];
};
function totals() {
  return { opening: 0n, debit: 0n, credit: 0n, closing: 0n };
}
function sourceRow(
  { account, ...change }: { account: string; debit: bigint; credit: bigint; closing: bigint },
  tables: SourceTrialBalanceRow[][],
): ComparisonRow {
  const old = totals();
  for (const row of tables.flat()) {
    if (row.isTotal || row.account !== account) continue;
    old.debit += row.debit;
    old.credit += row.credit;
    old.closing += row.closing;
  }
  return {
    account: `旧ソフトの「${account}」`,
    old,
    book: {
      ...totals(),
      debit: old.debit + change.debit,
      credit: old.credit + change.credit,
      closing: old.closing + change.closing,
    },
    difference: { ...totals(), ...change },
    different: true,
    detail: ["debit", "credit", "closing"],
  };
}
function compare(
  tables: SourceTrialBalanceRow[][],
  entries: ReturnType<typeof convertSourceEntries>["entries"],
  opening: ReturnType<typeof signedOpening>,
  mapping: JournalMapping,
  accounts: Map<string, Account>,
  names: Map<string, string>,
) {
  const result = reconcile(entries, tables, opening, mapping, accounts);
  const differentNames = new Set([
    ...result.differences.map((d) => d.account),
    ...result.onlyInJournal,
    ...result.onlyInTable,
  ]);
  const byId = new Map<string, { old: Totals; book: Totals }>();
  function get(id: string) {
    const current = byId.get(id) ?? { old: totals(), book: totals() };
    byId.set(id, current);
    return current;
  }
  const targets = new Map(mapping.accounts.map((a) => [accountKey(a), a.accountId]));
  for (const row of tables.flat()) {
    const id = targets.get(accountKey(row));
    if (!id || row.isTotal) continue;
    const old = get(id).old;
    old.opening += row.opening;
    old.debit += row.debit;
    old.credit += row.credit;
    old.closing += row.closing;
  }
  for (const row of opening) get(row.accountId).book.opening += row.amount;
  for (const { entry } of entries)
    for (const line of entry.lines) get(line.accountId).book[line.side] += line.amount;
  const differentIds = new Set(
    mapping.accounts.filter((a) => differentNames.has(a.account)).map((a) => a.accountId),
  );
  for (const row of result.openingDetails) differentIds.add(row.accountId);
  const rows = Array.from(byId, ([id, { old, book }]): ComparisonRow[] => {
    const account = accounts.get(id)!;
    const change = book.debit - book.credit;
    book.closing = book.opening + (normalSide(account.kind) === "debit" ? change : -change);
    const difference = {
      opening: book.opening - old.opening,
      debit: book.debit - old.debit,
      credit: book.credit - old.credit,
      closing: book.closing - old.closing,
    };
    const sources = new Set(
      mapping.accounts.filter((a) => a.accountId === id).map((a) => a.account),
    );
    return [
      {
        account: account.name,
        old,
        book,
        difference,
        different: differentIds.has(id) || Object.values(difference).some((n) => n !== 0n),
      },
      // Accounts of the old software sharing this one can cancel each other out.
      ...(sources.size > 1 ? result.differences : [])
        .filter((d) => sources.has(d.account))
        .map((d) => sourceRow(d, tables)),
      ...result.openingDetails
        .filter((d) => d.accountId === id)
        .map((d) => ({
          account: `${account.name} / ${names.get(d.subAccountId ?? d.partnerId ?? "") ?? "補助科目なし"}`,
          old: { ...totals(), opening: d.table },
          book: { ...totals(), opening: d.book },
          difference: { ...totals(), opening: d.book - d.table },
          different: true,
          detail: ["opening" as const],
        })),
    ];
  }).flat();
  return {
    ...result,
    rows,
    taxTotals: Array.from(result.taxTotals, ([code, amounts]) => ({ code, ...amounts })),
  };
}

async function plan(
  db: Db,
  year: FiscalYear,
  input: JournalImportInput,
  actor?: ActorOptions,
  lockedBook?: Awaited<ReturnType<typeof loadBook>>,
) {
  const throughDate = requiredDate("切替日").parse(input.throughDate);
  const date = toDbDate(throughDate);
  const fileName = requiredText("ファイル名", 255).parse(input.file.fileName);
  const file = parseJournalFile(input.file.bytes);
  const balances = (input.trialBalances ?? []).map((f) => ({
    fileName: f.fileName,
    ...parseTrialBalanceFile(f.bytes, f),
  }));
  const tables = balances.map((b) => b.rows);
  const failures = [
    ...file.failures.map((f) => ({ ...f, fileName })),
    ...balances.flatMap((b) => b.failures.map((f) => ({ ...f, fileName: b.fileName }))),
  ];
  const book = lockedBook ?? (await loadBook(db, year, date));
  const reasons: string[] = [];
  if (book.registered?.fileSha256 === file.fileHash)
    reasons.push(
      `このファイルは ${displayDate(todayInJapan(book.registered.createdAt))} に引き継ぎ済みです`,
    );
  else if (book.registered) reasons.push("この期にはすでに仕訳の引き継ぎがあります");
  if (date < year.startDate || date > year.endDate)
    reasons.push("切替日は帳簿の最初の期から選んでください");
  if (year.status !== "open" || year.lockedThrough)
    reasons.push("締めを戻してから登録してください");
  if (book.existing)
    reasons.push(
      `この期間には、すでに ${book.existing} 件の仕訳があります。取り消してから登録してください`,
    );
  if (book.nihoAppLinks) {
    const label =
      features.find((feature) => feature.connectedWalletLabel)?.connectedWalletLabel ??
      "外部サービス";
    reasons.push(`${label}と接続した口座があるため、仕訳を引き継げません`);
  }
  if (book.overlapping.length)
    reasons.push(
      `切替日までの口座の明細が ${book.overlapping.length} 件あります。無視にしてから登録してください`,
    );
  const dates = file.entries.map((e) => e.date).sort();
  const after = dates.filter((d) => d > throughDate).length;
  const before = dates.filter((d) => d < fromDbDate(year.startDate)).length;
  if (after) reasons.push(`${displayDate(throughDate)} より後の仕訳が ${after} 件あります`);
  if (before) reasons.push(`期首より前の仕訳が ${before} 件あります`);
  if (file.entries.length > MAX_JOURNAL_IMPORT_ENTRIES)
    reasons.push(`一度に登録できる仕訳は ${MAX_JOURNAL_IMPORT_ENTRIES} 件までです`);
  const sourceNames = new Set([
    ...file.entries.flatMap((entry) =>
      [...entry.debits, ...entry.credits].map((line) => line.account),
    ),
    ...tables.flatMap((table) => table.filter((row) => !row.isTotal).map((row) => row.account)),
  ]);
  if (
    input.createAccounts?.some((account) => !sourceNames.has(account.account)) ||
    input.createSubAccounts?.some((account) => !sourceNames.has(account.account))
  )
    throw new SettingsError("ファイルにある科目を選んでください");
  const partnerNames = new Set(
    file.entries.flatMap((entry) =>
      [...entry.debits, ...entry.credits].map((line) => line.partner),
    ),
  );
  if (input.createPartners?.some((name) => !partnerNames.has(name)))
    throw new SettingsError("ファイルにある取引先を選んでください");
  const { masters, input: prepared } = await prepareAccounts(db, input, book, actor);
  const { mapping, missing, automatic } = resolveMapping(prepared, masters, file.entries, tables);
  const accounts = new Map(masters.accounts.map((a) => [a.id, a]));
  const context = {
    fiscalYear: toFiscalYearContext(year),
    accounts,
    subAccounts: new Map(masters.subs.filter((s) => s.isActive).map((s) => [s.id, s])),
    taxRules: book.taxRules,
    taxCategoryCodes: new Set(book.taxes.map((t) => t.code)),
    commonSegmentId: book.segments.find((s) => s.code === CORPORATE_SEGMENT_CODE)?.id ?? "",
    inputTaxAccountId: masters.accounts.find((a) => a.code === INPUT_TAX_ACCOUNT_CODE)?.id ?? "",
    outputTaxAccountId: masters.accounts.find((a) => a.code === OUTPUT_TAX_ACCOUNT_CODE)?.id ?? "",
  };
  if (
    year.accountingMethod !== "tax_exclusive" &&
    booksTaxApart(
      file.entries.flatMap((e) => [...e.debits, ...e.credits]),
      mapping,
      context,
    )
  ) {
    reasons.push(
      "ファイルは税抜経理、この会社は税込経理です。設定 › 会計期間 の経理方式をそろえてください",
    );
  }
  // Only 一般課税 counts the credit purchase by purchase.
  if (file.lacksTransitionalTax && year.consumptionTax === "general")
    reasons.push(
      "この形式は経過措置の税区分が欠けることがあり、インボイスのない仕入の有無を確かめられません。freee の「CSVテンプレートでエクスポート」で「freee汎用形式」を選んで書き出してください",
    );
  const converted = convertSourceEntries(file.entries, mapping, context, file);
  if (!file.entries.length && !file.failures.length) reasons.push("仕訳がありません");
  if (resultHasAmbiguousMapping(mapping)) reasons.push("同じ旧科目の対応先を確認してください");
  failures.push(
    ...converted.failures
      .filter((f) => f.reason !== "対応が決まっていません")
      .map((f) => ({ ...f, fileName })),
  );
  if (failures.length) reasons.push(`読めない行が ${failures.length} 行あります`);
  if (missing.length) reasons.push(`対応の決まっていない名前が ${missing.length} 件あります`);
  const opening = book.opening ? [] : openingRows(tables, mapping, accounts);
  const result = compare(
    tables,
    converted.entries,
    signedOpening(book.opening?.lines ?? opening, accounts),
    mapping,
    accounts,
    new Map([...masters.subs, ...masters.partners].map((item) => [item.id, item.name])),
  );
  const excluded = balances.flatMap((b) =>
    b.excluded.map((row) => ({ ...row, fileName: b.fileName })),
  );
  const hasTrialBalance = tables.some((rows) => rows.some((row) => !row.isTotal));
  const reconciliation = {
    ...result,
    excluded,
    excludedCount: excluded.length,
    hasTrialBalance,
    // The totals of the accounts agree, but the balances below them were not in the file.
    withoutSubAccounts:
      hasTrialBalance &&
      mapping.accounts.some((a) => a.subAccountId) &&
      !tables.some((rows) => rows.some((row) => row.subAccount)),
    matched: result.matched && !missing.length && !failures.length,
  };
  if (book.founding && opening.length) reasons.push("設立の期には期首残高を登録できません");
  else if (!book.opening && opening.length && !missing.length) {
    const net = opening.reduce(
      (sum, line) => sum + (line.side === "debit" ? line.amount : -line.amount),
      0n,
    );
    if (net !== 0n) reasons.push("期首残高の貸借の合計が一致しません");
    if (
      opening.some(
        (line) => !["asset", "liability", "equity"].includes(accounts.get(line.accountId)!.kind),
      )
    )
      reasons.push("期首残高の科目を確認してください");
  }
  const needsReason = !reconciliation.matched;
  const differenceReason = input.differenceReason?.trim() || null;
  const preview = {
    basis: book.basis,
    entryCount: file.entries.length,
    period: { from: dates[0] ?? null, to: dates.at(-1) ?? null },
    failures,
    missing,
    automatic,
    needsReason,
    reasons:
      needsReason && !differenceReason ? [...reasons, "差額が残る理由を入力してください"] : reasons,
    reconciliation,
    choices: {
      accounts: book.accounts.filter((a) => a.isActive),
      subs: book.subs.filter((s) => s.isActive),
      segments: book.segments,
      partners: book.partners,
      taxes: book.taxes,
    },
    balances: balances.map((b) => ({
      fileName: b.fileName,
      headers: b.headers,
      columns: b.columns,
      needsColumns: b.failures.some(
        (f) => f.reason === "科目・期首・借方・貸方・期末の列を確認してください",
      ),
      rows: b.rows.map((row) => ({ row: row.row, name: row.account, isTotal: row.isTotal })),
      excluded: b.excluded,
    })),
  };
  return {
    preview,
    converted: converted.entries,
    opening,
    mapping,
    file,
    fileName,
    throughDate,
    differenceReason,
  };
}

/** The last day of the entries in the file, offered as 切替日; `null` when it cannot be read. */
export function journalFileLastDate(bytes: JournalImportFile["bytes"]): CalendarDate | null {
  return parseJournalFile(bytes).entries.reduce<CalendarDate | null>(
    (last, entry) => (last === null || entry.date > last ? entry.date : last),
    null,
  );
}

async function firstYear(db: Db) {
  const year = await db.fiscalYear.findFirst({ orderBy: { no: "asc" } });
  if (!year) throw new SettingsError("最初の期がまだありません。初期設定から作ってください");
  return year;
}

export async function previewJournalImport(db: Db, input: JournalImportInput) {
  return (await plan(db, await firstYear(db), input)).preview;
}
export type JournalImportPreview = Awaited<ReturnType<typeof previewJournalImport>>;

async function transaction<T>(db: Db, fn: (tx: Tx) => Promise<T>) {
  return "$transaction" in db ? db.$transaction(fn, options) : fn(db);
}

export async function registerJournalImport(
  db: Db,
  input: JournalImportInput & { basis: string },
  actor: ActorOptions,
) {
  return transaction(db, async (tx) => {
    await lockCarriedPeriod(tx, "exclusive");
    await assertNoCarriedTrades(tx);
    const [locked] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM fiscal_year ORDER BY no LIMIT 1 FOR UPDATE`;
    if (!locked) throw new SettingsError(CHANGED);
    const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: locked.id } });
    // Names are not unique: nobody may add the same 取引先 between the check and the insert.
    if (input.createPartners?.length) await lockSettings(tx, "partners");
    const book = await loadBook(tx, year, toDbDate(input.throughDate));
    if (book.basis !== input.basis) throw new SettingsError(CHANGED);
    const { preview, converted, opening, mapping, file, fileName, throughDate, differenceReason } =
      await plan(tx, year, input, actor, book);
    if (preview.reasons.length) throw new SettingsError(preview.reasons.join("。"));
    if (opening.length) {
      await openingYear(tx);
      await postJournalEntryInTransaction(
        tx,
        {
          fiscalYearId: year.id,
          entryDate: fromDbDate(year.startDate),
          kind: "opening",
          sourceKind: "system",
          description: "開始残高",
          lines: await buildOpeningLines(tx, opening),
        },
        { ...actor, carriedOpening: true },
      );
    }
    const id = newId();
    const row = await tx.journalImport.create({
      data: {
        id,
        fiscalYearId: year.id,
        throughDate: toDbDate(throughDate),
        sourceFormat: file.format,
        accountingMethod: year.accountingMethod,
        fileName,
        fileSha256: file.fileHash,
        entryCount: converted.length,
        createdBy: actor.actor,
        differenceReason,
        mapping: toAuditJson({
          accounts: mapping.accounts,
          departments: [...mapping.departments],
          partners: [...mapping.partners],
          taxes: [...mapping.taxes],
        }),
        reconciliation: toAuditJson(preview.reconciliation),
      },
    });
    const items = file.entries.map(({ firstRow, lastRow, sourceNo, fingerprint, occurrence }) => ({
      id: newId(),
      importId: id,
      firstRow,
      lastRow,
      sourceNo,
      fingerprint,
      occurrence,
    }));
    await insertChunks(items, (data) => tx.journalImportItem.createMany({ data }));
    const ids = new Map(items.map((item) => [item.firstRow, item.id]));
    const inputs = converted
      .sort(
        (a, b) =>
          a.source.date.localeCompare(b.source.date) || a.source.firstRow - b.source.firstRow,
      )
      .map(({ entry, source }) => ({ ...entry, sourceId: ids.get(source.firstRow)! }));
    await postJournalEntriesInTransaction(tx, year, inputs, actor.actor);
    await appendAuditLog(tx, {
      actor: actor.actor,
      action: "journal_import.register",
      entity: "journal_import",
      entityId: id,
      after: row,
      reason: differenceReason,
    });
    return row;
  });
}

export async function activeJournalImport(db: Db) {
  return db.journalImport.findFirst({ where: { status: "registered" } });
}

export type JournalImportResult = JournalImport;

export async function voidJournalImport(
  db: Db,
  input: { id: string; reason: string },
  actor: ActorOptions,
) {
  const reason = requiredText("取消の理由", 1000).parse(input.reason);
  return transaction(db, async (tx) => {
    await lockCarriedPeriod(tx, "exclusive");
    await assertNoCarriedTrades(tx);
    const before = await tx.journalImport.findUnique({
      where: { id: input.id },
      include: { items: { select: { id: true } } },
    });
    if (!before || before.status !== "registered")
      throw new SettingsError("有効な引き継ぎがありません");
    const ids = before.items.map((i) => i.id);
    // Match the individual correction order: entries first, then the fiscal year.
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM journal_entry WHERE source_kind='import'
    AND kind<>'reversal' AND source_id=ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM fiscal_year WHERE id=${before.fiscalYearId} FOR UPDATE`;
    const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: before.fiscalYearId } });
    if (year.status !== "open")
      throw new SettingsError("決算を進めている期の引き継ぎは取り消せません");
    if (locked.length !== before.entryCount || ids.length !== before.entryCount)
      throw new SettingsError("引き継いだ仕訳の件数が一致しません");
    const where = { id: { in: locked.map((row) => row.id) } };
    const originals = await tx.journalEntry.findMany({
      where,
      orderBy: { no: "asc" },
      include: {
        lines: {
          orderBy: { lineNo: "asc" },
          include: { memoTags: { select: { memoTagId: true } } },
        },
        reversal: { select: { id: true } },
      },
    });
    for (const original of originals) {
      if (original.status !== "posted" || original.replacedById || original.reversal)
        throw new SettingsError(`仕訳 No.${original.no} は訂正または取消済みです`);
      if (year.lockedThrough && original.entryDate <= year.lockedThrough)
        throw new SettingsError(`仕訳 No.${original.no} は締めた月にあります`);
    }
    const linked = await tx.journalEntry.findFirst({
      where: {
        ...where,
        OR: [
          { externalDocumentNumber: { isNot: null } },
          { retirementPayment: { isNot: null } },
          { walletTransactions: { some: { cancelledAt: null } } },
          { documentLinks: { some: {} } },
          { invoices: { some: {} } },
          { saleReceipts: { some: {} } },
          { disposedAssets: { some: {} } },
          { acquiredAssets: { some: {} } },
          { expenseClaims: { some: {} } },
          { expenseClaimReversals: { some: {} } },
          { expensePayments: { some: {} } },
          { expenseWait: { isNot: null } },
          { expensePaymentReversals: { some: {} } },
          { payables: { some: {} } },
          { payableWithholding: { isNot: null } },
          { feeWithholdingPayment: { isNot: null } },
          { payrollYearEnds: { some: {} } },
          { payrollPayouts: { some: {} } },
          { manualOpenTrade: { isNot: null } },
          { manualOpenTradeCancel: { isNot: null } },
          { manualTradeSettlement: { isNot: null } },
          { manualTradeReversal: { isNot: null } },
          { depositAllocation: { isNot: null } },
          { paymentRequests: { some: {} } },
          { receiptApprovalSources: { some: {} } },
          { replaces: { some: {} } },
        ],
      },
      select: { no: true },
    });
    if (linked) throw new SettingsError(`仕訳 No.${linked.no} はほかの記録と紐づいています`);
    await voidJournalEntriesInTransaction(tx, year, originals.map(toStoredEntry), {
      ...actor,
      reason,
    });
    const row = await tx.journalImport.update({
      where: { id: before.id },
      data: { status: "voided", voidedBy: actor.actor, voidedAt: new Date(), voidReason: reason },
    });
    const { items: _items, ...header } = before;
    await appendAuditLog(tx, {
      actor: actor.actor,
      action: "journal_import.void",
      entity: "journal_import",
      entityId: row.id,
      before: header,
      after: row,
      reason,
    });
    return row;
  });
}
