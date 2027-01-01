import { addDays, daysBetween, type CalendarDate } from "./date";
import { differsOnlyInFoodRate, taxCategoryCodeOn, type TaxCategoryOnInput } from "./food-tax";
import { abs, formatYen, type Money } from "./money";
import { recurringMonth, recurringOccurrences, type RecurringSchedule } from "./recurring";
import { isReservedAccount, TAX_LINE_ACCOUNT_CODES, walletAccountIdsOf } from "./simple-entry";
import { getTaxCategory } from "./tax-categories";
import { dictionaryAccount, isCashWithdrawal } from "./statement-dictionary";
import type { AccountGroup, AccountKind, SourceKind, Side } from "./types";

/**
 * 明細の推定とルール (15-statements §4, §10). Pure: the repository loads the rules, the history of
 * settled lines, the partners, accounts, wallets and the transfer candidates, and `suggest` turns one
 * statement line into the initial chips and the primary action of its row.
 */

// ---------------------------------------------------------------------------
// States and modes
// ---------------------------------------------------------------------------

export const WALLET_TRANSACTION_STATUSES = [
  "pending",
  "registered",
  "transfer",
  "ignored",
] as const;
export type WalletTransactionStatus = (typeof WALLET_TRANSACTION_STATUSES)[number];

export const WALLET_TRANSACTION_STATUS_LABELS: Readonly<Record<WalletTransactionStatus, string>> = {
  pending: "未処理",
  registered: "登録済み",
  transfer: "振替",
  ignored: "無視",
};

/** What a rule does with the lines it matches (01 §2 Rule.action.mode). */
export const RULE_MODES = ["register", "transfer", "ignore", "suggest"] as const;
export type RuleMode = (typeof RULE_MODES)[number];

export const RULE_MODE_LABELS: Readonly<Record<RuleMode, string>> = {
  register: "登録",
  transfer: "振替",
  ignore: "無視",
  suggest: "候補",
};

/** `in`: money into the wallet (amount > 0). `out`: money out of it (amount < 0). */
export type RuleSign = "in" | "out";

/** The conditions of a rule (15 §10); `null` = not set. All set conditions must hold (AND). */
export interface RuleMatch {
  descriptionContains: string | null;
  descriptionRegex: string | null;
  counterpartyContains: string | null;
  nihoAppCategory?: string | null;
  /** Bounds of |amount|, inclusive. */
  amountMin: Money | null;
  amountMax: Money | null;
  sign: RuleSign | null;
}

/** The lines other than the wallet's. A split computes the tax lines itself, so stored ones go. */
export function splitTemplateLines<T extends { accountId: string; side: Side }>(
  lines: readonly T[],
  walletAccountId: string,
  amount: Money,
  accounts: ReadonlyMap<string, { code: string }>,
): T[] | null {
  if (!amount || !walletAccountId) return null;
  const wallet = lines.filter((line) => line.accountId === walletAccountId);
  const side = amount > 0n ? "debit" : "credit";
  if (wallet.length !== 1 || wallet[0]?.side !== side) return null;
  const rest = lines.filter(
    (line) =>
      line.accountId !== walletAccountId &&
      !TAX_LINE_ACCOUNT_CODES.includes(accounts.get(line.accountId)?.code ?? ""),
  );
  return rest.some((line) => line.side !== side) ? rest : null;
}

export interface RuleAction {
  splitTemplateId?: string;
  mode: RuleMode;
  accountId: string | null;
  taxCategoryCode: string | null;
  partnerId: string | null;
  segmentId: string | null;
  /** The entry's 摘要; empty → the line's own description. */
  descriptionTemplate: string | null;
  transferToWalletId: string | null;
  ignoredReason: string | null;
}

export interface SuggestRule {
  splitTemplate?: { name: string; lines: readonly { accountId: string; side: Side }[] };
  name?: string | null;
  id: string;
  /** `null` = every wallet. */
  walletId: string | null;
  match: RuleMatch;
  action: RuleAction;
  autoPost: boolean;
  priority: number;
}

/** One statement line (明細) as `suggest` and `matchesRule` see it. */
export interface StatementLine {
  id: string;
  walletId: string;
  txnDate: CalendarDate;
  /** Signed: money into the wallet is positive. */
  amount: Money;
  descriptionRaw: string;
  counterpartyRaw: string | null;
  nihoAppCategory?: string | null;
  suggestedTaxCategoryCode?: string | null;
  salesRefund?: boolean;
}

// ---------------------------------------------------------------------------
// Normalized text
// ---------------------------------------------------------------------------

/** NFKC (full-width ASCII and half-width kana fold to one form), lower-case, trimmed. */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase().trim();
}

/** `normalizeText` without any whitespace. */
function compactText(text: string): string {
  return normalizeText(text).replace(/\s+/gu, "");
}

/**
 * The key that tells two lines of the same kind apart from the rest (15 §4): normalized, then without
 * whitespace, digits and punctuation or symbols; letters (kana and kanji too) stay.
 * 「Vデビット GOOGLE CLOUD JAPAN 11/05」 and 「… 12/05」 share the key 「vデビットgooglecloudjapan」.
 */
export function descriptionKey(text: string): string {
  return normalizeText(text).replace(/[\s\d\p{P}\p{S}]/gu, "");
}

/**
 * 「摘要に含む」「振込人に含む」 (15 §10). A condition made only of letters (what 「ルールにする」
 * proposes: the key of the description) is looked up in the key of the text, so the dates and
 * numbers a bank adds between the words do not matter. A condition with digits or symbols
 * (「振込 2」「11/05」) is looked up in the normalized text without whitespace, so those still count.
 * Case, full-width / half-width and whitespace are ignored either way.
 */
function containsCondition(text: string, condition: string): boolean {
  const compact = compactText(condition);
  if (compact === "") return true;
  const key = descriptionKey(condition);
  if (key === compact) return descriptionKey(text).includes(key);
  return compactText(text).includes(compact);
}

/** A rule's regular expression is at most this long (15 §4). */
export const RULE_REGEX_MAX_LENGTH = 200;

function compileRuleRegex(source: string): RegExp | null {
  if (source.length > RULE_REGEX_MAX_LENGTH) return null;
  try {
    return new RegExp(source, "iu");
  } catch {
    return null;
  }
}

/** Whether a 「摘要の正規表現」 can be saved: it compiles with the `iu` flags and is ≤ 200 characters. */
export function isValidRuleRegex(source: string): boolean {
  return compileRuleRegex(source) !== null;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

function isBlank(value: string | null): boolean {
  return value === null || value.trim() === "";
}

/** Whether a rule has at least one condition (a rule without any never matches). */
export function hasRuleCondition(match: RuleMatch): boolean {
  return (
    !isBlank(match.descriptionContains) ||
    !isBlank(match.descriptionRegex) ||
    !isBlank(match.counterpartyContains) ||
    !isBlank(match.nihoAppCategory ?? null) ||
    match.amountMin !== null ||
    match.amountMax !== null ||
    match.sign !== null
  );
}

/**
 * Whether a rule matches a line (15 §10): the wallet (`null` = any), the sign, |amount| within the
 * bounds, 「摘要に含む」, the regular expression on the normalized description (`iu`; an invalid one
 * never matches) and 「振込人に含む」 (no counterparty → no match). All set conditions must hold.
 */
export function matchesRule(
  rule: Pick<SuggestRule, "walletId" | "match">,
  line: StatementLine,
): boolean {
  const { match } = rule;
  if (!hasRuleCondition(match)) return false;
  if (match.nihoAppCategory && match.nihoAppCategory !== line.nihoAppCategory) return false;
  if (rule.walletId !== null && rule.walletId !== line.walletId) return false;
  if (match.sign === "in" && !(line.amount > 0n)) return false;
  if (match.sign === "out" && !(line.amount < 0n)) return false;
  const size = abs(line.amount);
  if (match.amountMin !== null && size < match.amountMin) return false;
  if (match.amountMax !== null && size > match.amountMax) return false;
  if (!isBlank(match.descriptionContains)) {
    if (!containsCondition(line.descriptionRaw, match.descriptionContains ?? "")) return false;
  }
  if (!isBlank(match.descriptionRegex)) {
    const regex = compileRuleRegex(match.descriptionRegex ?? "");
    if (!regex) return false;
    try {
      if (!regex.test(normalizeText(line.descriptionRaw))) return false;
    } catch {
      return false;
    }
  }
  if (!isBlank(match.counterpartyContains)) {
    if (line.counterpartyRaw === null) return false;
    if (!containsCondition(line.counterpartyRaw, match.counterpartyContains ?? "")) return false;
  }
  return true;
}

/** The order rules are tried in: the highest priority first, then the oldest (ULIDs sort by creation). */
export function compareRules(
  a: Pick<SuggestRule, "id" | "priority">,
  b: Pick<SuggestRule, "id" | "priority">,
): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

// ---------------------------------------------------------------------------
// Accounts a statement line can be registered to
// ---------------------------------------------------------------------------

export type StatementDirection = "in" | "out";

/** 入金 (amount ≥ 0 counts as in) or 出金. */
export function statementDirection(amount: Money, salesRefund = false): StatementDirection {
  return amount < 0n && !salesRefund ? "out" : "in";
}

/**
 * The account kinds a line can be registered to (15 §1): 入金 is 収益・資産・負債・純資産 (capital and
 * loans paid in), 出金 is 費用・資産・負債 (prepayments, fixed assets, repaying payables and loans).
 */
export const STATEMENT_ACCOUNT_KINDS: Readonly<Record<StatementDirection, readonly AccountKind[]>> =
  {
    in: ["revenue", "asset", "liability", "equity"],
    out: ["expense", "asset", "liability"],
  };

/**
 * Whether an account can take a line of this direction: active, of an allowed kind, and not reserved
 * (`isReservedAccount`: a wallet's account, cash and deposits, 仮受・仮払消費税 — money between
 * wallets is a transfer).
 */
export function allowedStatementAccount(
  account: {
    id: string;
    code: string;
    kind: AccountKind;
    isCashLike?: boolean;
    isActive?: boolean;
  },
  direction: StatementDirection,
  walletAccountIds: ReadonlySet<string>,
): boolean {
  if (account.isActive === false) return false;
  if (!STATEMENT_ACCOUNT_KINDS[direction].includes(account.kind)) return false;
  return !isReservedAccount(account, walletAccountIds);
}

/** A tax category fits a direction: 入金 → 売上側 or 対象外, 出金 → 仕入側 or 対象外. */
function taxFits(code: string, direction: StatementDirection): boolean {
  const category = getTaxCategory(code);
  if (!category) return false;
  if (category.direction === "none") return true;
  return category.direction === (direction === "in" ? "sales" : "purchase");
}

/** The window for suggesting a rule from recent statement registrations (15 §4.1). */
export const RULE_SUGGESTION_LOOKBACK_DAYS = 180;
export const RULE_SUGGESTION_DISMISS_DAYS = 90;

export interface RuleSuggestionHistory extends StatementLine {
  settledAt: Date;
  /** Null for settlements that cannot supply a single account for the next statement. */
  accountId: string | null;
  partnerId: string | null;
}

export function repeatedRuleSuggestions<T extends RuleSuggestionHistory>(
  history: readonly T[],
  today: CalendarDate,
  rules: readonly SuggestRule[],
) {
  const from = addDays(today, 1 - RULE_SUGGESTION_LOOKBACK_DAYS);
  const groups = new Map<string, { description: string; sign: RuleSign; rows: T[] }>();
  const ordered = [...history].sort(
    (a, b) => b.settledAt.getTime() - a.settledAt.getTime() || b.id.localeCompare(a.id),
  );
  for (const row of ordered) {
    if (row.txnDate < from || row.txnDate > today || row.amount === 0n) continue;
    const description = descriptionKey(row.descriptionRaw);
    if (!description || description.length > 100) continue;
    const sign = statementDirection(row.amount);
    const key = JSON.stringify([row.walletId, description, sign]);
    const group = groups.get(key) ?? { description, sign, rows: [] };
    // The fourth result distinguishes a new streak from another registration in the same streak.
    if (group.rows.length < 4) group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(({ description, sign, rows }) => {
    const [latest, second, third, previous] = rows;
    if (!latest?.accountId || !second || !third) return [];
    const same = (row: T) =>
      row.accountId === latest.accountId && row.partnerId === latest.partnerId;
    if (!same(second) || !same(third)) return [];
    const recent = [latest, second, third];
    if (rules.some((rule) => recent.every((row) => matchesRule(rule, row)))) return [];
    return [{ description, sign, recent, latest, newlyEligible: !previous || !same(previous) }];
  });
}

// ---------------------------------------------------------------------------
// suggest
// ---------------------------------------------------------------------------

/** A settled line (registered or transfer, its entry posted), keyed by `descriptionKey`. */
export interface SuggestHistoryItem {
  walletId: string;
  key: string;
  txnDate: CalendarDate;
  mode: "register" | "transfer";
  accountId: string | null;
  taxCategoryCode: string | null;
  partnerId: string | null;
  segmentId: string | null;
  transferToWalletId: string | null;
}

export interface SuggestPartner {
  id: string;
  name: string;
  nameKana: string | null;
  defaultAccountId: string | null;
  defaultTaxCategoryCode: string | null;
  defaultSegmentId: string | null;
  isActive: boolean;
}

export interface SuggestAccount {
  standardChart?: boolean;
  name?: string;
  group?: AccountGroup;
  id: string;
  code: string;
  kind: AccountKind;
  defaultTaxCategoryCode: string | null;
  defaultSegmentId: string | null;
  isCashLike: boolean;
  isActive: boolean;
}

export interface SuggestWallet {
  kind?: string;
  id: string;
  accountId: string;
  defaultSegmentId: string | null;
  isActive: boolean;
}

/**
 * The other side of a transfer (15 §8): a pending line of another wallet (`txn`) or a posted transfer
 * entry (`entry`). `walletId` is the other wallet; `amount` is signed as the other side sees it.
 */
export interface TransferCandidate {
  kind: "txn" | "entry";
  id: string;
  walletId: string;
  date: CalendarDate;
  amount: Money;
  description: string;
  /** The entry's number (`entry` candidates). */
  entryNo: number | null;
}

/**
 * An active recurring item (21-cashflow §10.6) as the 定期取引 stage reads it: the entry it would
 * register and the months already registered (§10.2), which the stage leaves out.
 */
export interface SuggestRecurringItem extends RecurringSchedule {
  id: string;
  name: string;
  walletId: string;
  /** Signed from the wallet's point of view: deposits are positive. */
  amount: Money;
  /** 振替: the other wallet; `null` for 収入 / 支出. */
  transferWalletId: string | null;
  /** 収入 / 支出: the account of the entry (`null` for 振替). */
  accountId: string | null;
  taxCategoryCode: string | null;
  partnerId: string | null;
  segmentId: string | null;
  /** `YYYY-MM` of the occurrences already registered (§10.2 (a)・(b)). */
  bookedMonths: ReadonlySet<string>;
}

/** An occurrence is looked for this many days before and after the line's date (§10.6). */
export const RECURRING_MATCH_DAYS = 7;

export interface SuggestBookItem {
  entryDate: CalendarDate;
  sourceKind: SourceKind;
  accountId: string;
  taxCategoryCode: string | null;
  partnerId: string | null;
  segmentId: string | null;
}

export interface SuggestContext {
  book?: Record<
    RuleSign,
    {
      byDescription: ReadonlyMap<string, SuggestBookItem>;
      byPartner: ReadonlyMap<string, SuggestBookItem>;
    }
  >;
  /** The active rules (any order: `compareRules` decides). */
  rules: readonly SuggestRule[];
  /** Settled lines by `descriptionKey`, newest first. */
  history: ReadonlyMap<string, readonly SuggestHistoryItem[]>;
  partners: readonly SuggestPartner[];
  accounts: ReadonlyMap<string, SuggestAccount>;
  wallets: ReadonlyMap<string, SuggestWallet>;
  /** The transfer candidates of this line. */
  candidates: readonly TransferCandidate[];
  /** The active recurring items (§10.6); absent = the 定期取引 stage is skipped. */
  recurring?: readonly SuggestRecurringItem[];
  /** The result is posted without a look: a saved 8% is not read as 1% (02 §3). */
  unattended?: boolean;
}

export type SuggestionSource =
  "rule" | "candidate" | "recurring" | "history" | "book" | "partner" | "general" | "default";

export interface Suggestion {
  splitTemplate?: { id: string; name: string };
  accountEvidence?:
    | { source: "rule" | "recurring" | "general"; label: string }
    | { source: "history"; date: CalendarDate }
    | { source: "book" | "partner"; date: CalendarDate; sourceKind: SourceKind };
  /** The primary action of the row. */
  mode: "register" | "transfer" | "ignore";
  /** The stage that decided the suggestion; `none` when nothing was found. */
  source: SuggestionSource | "none";
  ruleId: string | null;
  /** The rule settles matching lines on import (§11). */
  autoPost: boolean;
  accountId: string | null;
  taxCategoryCode: string | null;
  partnerId: string | null;
  segmentId: string | null;
  /** The entry's 摘要 (a rule's template); `null` → the line's own description. */
  description: string | null;
  transferToWalletId: string | null;
  candidate: { kind: "txn" | "entry"; id: string } | null;
  ignoredReason: string | null;
  /** The recurring item the 定期取引 stage matched (21-cashflow §10.6), else `null`. */
  recurringItemId: string | null;
  /** Where each chip came from: a rule's are drawn solid, the others dotted. */
  sources: {
    account: SuggestionSource | null;
    taxCategory: SuggestionSource | null;
    partner: SuggestionSource | null;
    segment: SuggestionSource | null;
    transfer: SuggestionSource | null;
  };
}

/** Days between the line and a candidate (absolute). */
function distance(date: CalendarDate, other: CalendarDate): number {
  return Math.abs(daysBetween(date, other));
}

/** The nearest candidate by date (then by id), optionally only those of one wallet. */
export function bestTransferCandidate(
  candidates: readonly TransferCandidate[],
  txnDate: CalendarDate,
  walletId?: string | null,
): TransferCandidate | null {
  let best: TransferCandidate | null = null;
  for (const candidate of candidates) {
    if (walletId && candidate.walletId !== walletId) continue;
    if (!best) {
      best = candidate;
      continue;
    }
    const a = distance(txnDate, candidate.date);
    const b = distance(txnDate, best.date);
    if (a < b || (a === b && candidate.id < best.id)) best = candidate;
  }
  return best;
}

/** Legal-form words left out of a partner's name before it is looked for in a description. */
const LEGAL_FORM_WORDS = [
  "一般社団法人",
  "株式会社",
  "合同会社",
  "有限会社",
  "カブシキガイシャ",
  "ゴウドウガイシャ",
  "ユウゲンガイシャ",
  "(株)",
  "(同)",
  "(有)",
].map(normalizeText);

/** Bank-style abbreviations: 「カ)カクウ」「カクウ(カ」, 「ド)…」「…(ド」 (normalized: ASCII parentheses). */
const BANK_LEGAL_FORM = /^(?:カ|ド|ユ)\)|\((?:カ|ド|ユ)$/gu;

/** A partner's name without its legal form, as a description key. */
export function partnerNameKey(name: string): string {
  let text = normalizeText(name);
  for (const word of LEGAL_FORM_WORDS) text = text.replaceAll(word, "");
  return descriptionKey(text.trim().replace(BANK_LEGAL_FORM, ""));
}

/** Keys shorter than this would match too many descriptions. */
const PARTNER_KEY_MIN_LENGTH = 3;

/** The partner named in the description or counterparty: the longest name (or kana) found wins. */
function findPartner(
  line: StatementLine,
  partners: readonly SuggestPartner[],
): SuggestPartner | null {
  const texts = [line.descriptionRaw, line.counterpartyRaw ?? ""].map(descriptionKey);
  let best: { partner: SuggestPartner; length: number } | null = null;
  for (const partner of partners) {
    if (!partner.isActive) continue;
    for (const name of [partner.name, partner.nameKana ?? ""]) {
      const key = partnerNameKey(name);
      if (key.length < PARTNER_KEY_MIN_LENGTH) continue;
      if (!texts.some((text) => text.includes(key))) continue;
      if (
        !best ||
        key.length > best.length ||
        (key.length === best.length && partner.id < best.partner.id)
      ) {
        best = { partner, length: key.length };
      }
    }
  }
  return best?.partner ?? null;
}

/** Where the tax category comes from: `evidence` (the app's own record) is taken as it is. */
type TaxOrigin = TaxCategoryOnInput["origin"] | "evidence";

interface SuggestionDraft extends Suggestion {
  taxOrigin: TaxOrigin;
}

function emptySuggestion(): SuggestionDraft {
  return {
    taxOrigin: "default",
    mode: "register",
    source: "none",
    ruleId: null,
    autoPost: false,
    accountId: null,
    taxCategoryCode: null,
    partnerId: null,
    segmentId: null,
    description: null,
    transferToWalletId: null,
    candidate: null,
    ignoredReason: null,
    recurringItemId: null,
    sources: { account: null, taxCategory: null, partner: null, segment: null, transfer: null },
  };
}

interface Fields {
  accountId: string | null;
  taxCategoryCode: string | null;
  taxOrigin: TaxOrigin;
  partnerId: string | null;
  segmentId: string | null;
}

/**
 * Fills the empty fields of a register suggestion from one stage; a field already set by an earlier
 * stage is never overwritten. Accounts that cannot take the line (direction, reserved, inactive) and
 * tax categories of the other direction are dropped; partners must be known and active.
 */
function fill(
  suggestion: SuggestionDraft,
  fields: Partial<Fields>,
  source: SuggestionSource,
  line: StatementLine,
  context: SuggestContext,
  walletAccountIds: ReadonlySet<string>,
): void {
  const direction = statementDirection(line.amount, line.salesRefund);
  const { sources } = suggestion;
  if (suggestion.accountId === null && fields.accountId) {
    const account = context.accounts.get(fields.accountId);
    if (account && allowedStatementAccount(account, direction, walletAccountIds)) {
      suggestion.accountId = account.id;
      sources.account = source;
    }
  }
  if (suggestion.taxCategoryCode === null && fields.taxCategoryCode) {
    if (taxFits(fields.taxCategoryCode, direction)) {
      suggestion.taxCategoryCode = fields.taxCategoryCode;
      suggestion.taxOrigin = fields.taxOrigin ?? "default";
      sources.taxCategory = source;
    }
  }
  if (suggestion.partnerId === null && fields.partnerId) {
    const partner = context.partners.find((item) => item.id === fields.partnerId);
    if (partner?.isActive) {
      suggestion.partnerId = partner.id;
      sources.partner = source;
    }
  }
  if (suggestion.segmentId === null && fields.segmentId) {
    suggestion.segmentId = fields.segmentId;
    sources.segment = source;
  }
}

function hasAnyField(suggestion: Suggestion): boolean {
  return (
    suggestion.accountId !== null ||
    suggestion.taxCategoryCode !== null ||
    suggestion.partnerId !== null ||
    suggestion.segmentId !== null
  );
}

/** A transfer target: another active wallet. */
function transferTarget(
  walletId: string | null,
  line: StatementLine,
  context: SuggestContext,
): string | null {
  if (!walletId || walletId === line.walletId) return null;
  return context.wallets.get(walletId)?.isActive ? walletId : null;
}

function applyRule(
  suggestion: SuggestionDraft,
  rule: SuggestRule,
  line: StatementLine,
  context: SuggestContext,
  walletAccountIds: ReadonlySet<string>,
): void {
  const { action } = rule;
  suggestion.source = "rule";
  suggestion.ruleId = rule.id;
  suggestion.autoPost = rule.autoPost && action.mode !== "suggest";
  switch (action.mode) {
    case "register":
    case "suggest":
      suggestion.mode = "register";
      suggestion.description = isBlank(action.descriptionTemplate)
        ? null
        : action.descriptionTemplate;
      fill(suggestion, action, "rule", line, context, walletAccountIds);
      if (suggestion.accountId) {
        suggestion.accountEvidence = {
          source: "rule",
          label: rule.name ?? describeRuleMatch(rule.match),
        };
      }
      return;
    case "transfer": {
      suggestion.mode = "transfer";
      suggestion.transferToWalletId = transferTarget(action.transferToWalletId, line, context);
      suggestion.sources.transfer = "rule";
      const candidate = suggestion.transferToWalletId
        ? bestTransferCandidate(context.candidates, line.txnDate, suggestion.transferToWalletId)
        : null;
      suggestion.candidate = candidate ? { kind: candidate.kind, id: candidate.id } : null;
      return;
    }
    case "ignore":
      suggestion.mode = "ignore";
      suggestion.ignoredReason = isBlank(action.ignoredReason) ? null : action.ignoredReason;
      return;
  }
}

/**
 * The recurring item of a line (21-cashflow §10.6): of the line's wallet, the same signed amount,
 * an occurrence within ±7 days of the line's date whose month is not registered yet. The nearest
 * occurrence wins, then the name, then the id. A 振替 needs its other wallet to be active, and a
 * 収入 / 支出 an account the line can take (the stage must decide its chips).
 */
function matchRecurring(
  line: StatementLine,
  context: SuggestContext,
  walletAccountIds: ReadonlySet<string>,
): SuggestRecurringItem | null {
  const items = context.recurring ?? [];
  if (items.length === 0) return null;
  const direction = statementDirection(line.amount, line.salesRefund);
  const range = {
    after: addDays(line.txnDate, -(RECURRING_MATCH_DAYS + 1)),
    through: addDays(line.txnDate, RECURRING_MATCH_DAYS),
  };
  let best: { item: SuggestRecurringItem; distance: number } | null = null;
  for (const item of items) {
    if (item.walletId !== line.walletId || item.amount !== line.amount) continue;
    if (item.transferWalletId !== null) {
      if (!transferTarget(item.transferWalletId, line, context)) continue;
    } else {
      const account = item.accountId ? context.accounts.get(item.accountId) : undefined;
      if (!account || !allowedStatementAccount(account, direction, walletAccountIds)) continue;
    }
    for (const date of recurringOccurrences(item, range)) {
      if (item.bookedMonths.has(recurringMonth(date))) continue;
      const gap = distance(line.txnDate, date);
      if (
        !best ||
        gap < best.distance ||
        (gap === best.distance &&
          (item.name < best.item.name || (item.name === best.item.name && item.id < best.item.id)))
      ) {
        best = { item, distance: gap };
      }
    }
  }
  return best?.item ?? null;
}

function applyRecurring(
  suggestion: SuggestionDraft,
  item: SuggestRecurringItem,
  line: StatementLine,
  context: SuggestContext,
  walletAccountIds: ReadonlySet<string>,
): void {
  suggestion.source = "recurring";
  suggestion.recurringItemId = item.id;
  if (item.transferWalletId !== null) {
    suggestion.mode = "transfer";
    suggestion.transferToWalletId = transferTarget(item.transferWalletId, line, context);
    suggestion.sources.transfer = "recurring";
    const nearest = suggestion.transferToWalletId
      ? bestTransferCandidate(context.candidates, line.txnDate, suggestion.transferToWalletId)
      : null;
    suggestion.candidate = nearest ? { kind: nearest.kind, id: nearest.id } : null;
    return;
  }
  // 摘要 stays the line's own (§10.6).
  fill(suggestion, { ...item, taxOrigin: "saved" }, "recurring", line, context, walletAccountIds);
  if (suggestion.accountId) suggestion.accountEvidence = { source: "recurring", label: item.name };
}

/** The settled line to copy: the newest of the same wallet, else the newest of any wallet. */
function historyItem(
  key: string,
  walletId: string,
  context: SuggestContext,
): SuggestHistoryItem | null {
  if (key === "") return null;
  const items = context.history.get(key) ?? [];
  return items.find((item) => item.walletId === walletId) ?? items[0] ?? null;
}

/**
 * Later stages fill gaps only. Only the winning rule may settle a line on import (15 §11). The tax
 * category found is read on the line's date (`taxCategoryCodeOn`), with the account finally chosen.
 */
export function suggest(line: StatementLine, context: SuggestContext): Suggestion {
  const { taxOrigin, ...suggestion } = draftSuggestion(line, context);
  const recorded = line.suggestedTaxCategoryCode;
  if (taxOrigin === "evidence") return suggestion;
  // A rule or the history knows food, and the app's record the rate that was charged.
  if (recorded && differsOnlyInFoodRate(recorded, suggestion.taxCategoryCode ?? ""))
    return { ...suggestion, taxCategoryCode: recorded };
  return {
    ...suggestion,
    taxCategoryCode: taxCategoryCodeOn(suggestion.taxCategoryCode, {
      date: line.txnDate,
      origin: suggestion.autoPost || context.unattended ? "saved" : taxOrigin,
      accountCode: context.accounts.get(suggestion.accountId ?? "")?.code,
    }),
  };
}

function draftSuggestion(line: StatementLine, context: SuggestContext): SuggestionDraft {
  const suggestion = emptySuggestion();
  if (line.amount === 0n) {
    suggestion.mode = "ignore";
    return suggestion;
  }
  const walletAccountIds = walletAccountIdsOf(context.wallets.values());

  const direction = statementDirection(line.amount);
  const book = context.book?.[direction];
  const key = descriptionKey(line.descriptionRaw);
  const wallet = context.wallets.get(line.walletId);
  const rule = [...context.rules].sort(compareRules).find((item) => {
    if (!matchesRule(item, line)) return false;
    if (!item.action.splitTemplateId) return true;
    return (
      item.splitTemplate &&
      wallet?.isActive &&
      splitTemplateLines(item.splitTemplate.lines, wallet.accountId, line.amount, context.accounts)
    );
  });
  const candidate = rule ? null : bestTransferCandidate(context.candidates, line.txnDate);
  const recurring = rule || candidate ? null : matchRecurring(line, context, walletAccountIds);
  if (rule) {
    applyRule(suggestion, rule, line, context, walletAccountIds);
    if (rule.action.splitTemplateId && rule.splitTemplate) {
      suggestion.splitTemplate = { id: rule.action.splitTemplateId, name: rule.splitTemplate.name };
      return suggestion;
    }
  } else if (candidate) {
    suggestion.mode = "transfer";
    suggestion.source = "candidate";
    suggestion.transferToWalletId = candidate.walletId;
    suggestion.candidate = { kind: candidate.kind, id: candidate.id };
    suggestion.sources.transfer = "candidate";
  } else if (recurring) {
    applyRecurring(suggestion, recurring, line, context, walletAccountIds);
  } else {
    if (line.suggestedTaxCategoryCode) {
      fill(
        suggestion,
        { taxCategoryCode: line.suggestedTaxCategoryCode, taxOrigin: "evidence" },
        "default",
        line,
        context,
        walletAccountIds,
      );
    }
    const item = historyItem(key, line.walletId, context);
    if (item?.mode === "transfer") {
      const target = transferTarget(item.transferToWalletId, line, context);
      if (target) {
        suggestion.mode = "transfer";
        suggestion.source = "history";
        suggestion.transferToWalletId = target;
        suggestion.sources.transfer = "history";
        const nearest = bestTransferCandidate(context.candidates, line.txnDate, target);
        suggestion.candidate = nearest ? { kind: nearest.kind, id: nearest.id } : null;
      }
    } else if (item) {
      fill(
        suggestion,
        { ...item, taxOrigin: item.txnDate },
        "history",
        line,
        context,
        walletAccountIds,
      );
      if (hasAnyField(suggestion)) suggestion.source = "history";
      if (suggestion.accountId)
        suggestion.accountEvidence = { source: "history", date: item.txnDate };
    }
    const previous = book?.byDescription.get(key);
    if (suggestion.mode === "register" && !suggestion.accountId && previous) {
      fill(
        suggestion,
        { ...previous, taxOrigin: previous.entryDate },
        "book",
        line,
        context,
        walletAccountIds,
      );
      if (suggestion.accountId) {
        suggestion.source = "book";
        suggestion.accountEvidence = {
          source: "book",
          date: previous.entryDate,
          sourceKind: previous.sourceKind,
        };
      }
    }
  }
  if (suggestion.mode !== "register") return suggestion;

  if (line.suggestedTaxCategoryCode) {
    fill(
      suggestion,
      { taxCategoryCode: line.suggestedTaxCategoryCode, taxOrigin: "evidence" },
      "default",
      line,
      context,
      walletAccountIds,
    );
  }

  // 6. 取引先の既定: the partner chosen so far, else the one named in the text.
  const partner =
    (suggestion.partnerId
      ? context.partners.find((item) => item.id === suggestion.partnerId)
      : undefined) ?? findPartner(line, context.partners);
  if (partner?.isActive) {
    const before = hasAnyField(suggestion);
    const previous =
      !partner.defaultAccountId && !suggestion.accountId
        ? book?.byPartner.get(partner.id)
        : undefined;
    fill(
      suggestion,
      {
        partnerId: partner.id,
        accountId: partner.defaultAccountId,
        taxCategoryCode: partner.defaultTaxCategoryCode,
        segmentId: partner.defaultSegmentId,
      },
      "partner",
      line,
      context,
      walletAccountIds,
    );
    if (previous) {
      fill(
        suggestion,
        { ...previous, taxOrigin: previous.entryDate },
        "partner",
        line,
        context,
        walletAccountIds,
      );
      if (suggestion.accountId) {
        suggestion.accountEvidence = {
          source: "partner",
          date: previous.entryDate,
          sourceKind: previous.sourceKind,
        };
      }
    }
    if (!before && hasAnyField(suggestion)) suggestion.source = "partner";
  }

  let taxUnclear = false;
  if (!suggestion.accountId && !line.salesRefund && !suggestion.autoPost) {
    if (direction === "out" && suggestion.source === "none" && isCashWithdrawal(key)) {
      const cash = [...context.wallets.values()].filter(
        (wallet) => wallet.isActive && wallet.kind === "cash",
      );
      const [target] = cash;
      if (target && cash.length === 1 && target.id !== line.walletId) {
        suggestion.mode = "transfer";
        suggestion.source = "general";
        suggestion.sources.transfer = "general";
        suggestion.transferToWalletId = target.id;
        return suggestion;
      }
    }
    const general = dictionaryAccount(key, direction, context.accounts);
    if (general) {
      fill(suggestion, general, "general", line, context, walletAccountIds);
      if (suggestion.accountId) {
        taxUnclear = general.taxUnclear;
        if (suggestion.source === "none" || suggestion.source === "partner")
          suggestion.source = "general";
        suggestion.accountEvidence = { source: "general", label: general.label };
      }
    }
  }

  // 8. 科目の既定, then the wallet's segment.
  const before = hasAnyField(suggestion);
  const account = suggestion.accountId ? context.accounts.get(suggestion.accountId) : undefined;
  fill(
    suggestion,
    {
      taxCategoryCode: taxUnclear ? null : (account?.defaultTaxCategoryCode ?? null),
      segmentId: account?.defaultSegmentId ?? wallet?.defaultSegmentId ?? null,
    },
    "default",
    line,
    context,
    walletAccountIds,
  );
  if (!before && hasAnyField(suggestion)) suggestion.source = "default";
  return suggestion;
}

// ---------------------------------------------------------------------------
// Summaries of a rule (the table of 設定 › ルール and the display name, 15 §10)
// ---------------------------------------------------------------------------

/** Names of the rows a rule refers to (id → name). Unknown ids are shown as 「不明」. */
export interface RuleNames {
  splitTemplates?: ReadonlyMap<string, string>;
  accounts: ReadonlyMap<string, string>;
  partners: ReadonlyMap<string, string>;
  segments: ReadonlyMap<string, string>;
  wallets: ReadonlyMap<string, string>;
}

/** 「摘要に「カクウフドウサン」 · 出金 · 50,000〜100,000」. */
export function describeRuleMatch(match: RuleMatch): string {
  const parts: string[] = [];
  if (!isBlank(match.descriptionContains)) parts.push(`摘要に「${match.descriptionContains}」`);
  if (!isBlank(match.descriptionRegex)) parts.push(`摘要が /${match.descriptionRegex}/`);
  if (match.nihoAppCategory) parts.push(`NIHO アプリの区分「${match.nihoAppCategory}」`);
  if (!isBlank(match.counterpartyContains)) parts.push(`振込人に「${match.counterpartyContains}」`);
  if (match.sign) parts.push(match.sign === "in" ? "入金" : "出金");
  const { amountMin: min, amountMax: max } = match;
  if (min !== null && max !== null) parts.push(`${formatYen(min)}〜${formatYen(max)}`);
  else if (min !== null) parts.push(`${formatYen(min)} 以上`);
  else if (max !== null) parts.push(`${formatYen(max)} 以下`);
  return parts.length > 0 ? parts.join(" · ") : "条件なし";
}

/** 「登録: 地代家賃 / 課税仕入 10% / 架空不動産 / 鎌倉」「振替 → 現金」「無視」「候補: 通信費」. */
export function describeRuleAction(action: RuleAction, names: RuleNames): string {
  const name = (map: ReadonlyMap<string, string>, id: string) => map.get(id) ?? "不明";
  if (action.splitTemplateId) {
    const template = names.splitTemplates?.get(action.splitTemplateId);
    return template ? `分割: ${template}` : "テンプレートが使えません";
  }
  switch (action.mode) {
    case "register":
    case "suggest": {
      const parts: string[] = [];
      if (action.accountId) parts.push(name(names.accounts, action.accountId));
      if (action.taxCategoryCode) {
        parts.push(getTaxCategory(action.taxCategoryCode)?.name ?? action.taxCategoryCode);
      }
      if (action.partnerId) parts.push(name(names.partners, action.partnerId));
      if (action.segmentId) parts.push(name(names.segments, action.segmentId));
      const label = RULE_MODE_LABELS[action.mode];
      return parts.length > 0 ? `${label}: ${parts.join(" / ")}` : label;
    }
    case "transfer":
      return action.transferToWalletId
        ? `振替 → ${name(names.wallets, action.transferToWalletId)}`
        : "振替";
    case "ignore":
      return isBlank(action.ignoredReason) ? "無視" : `無視（${action.ignoredReason}）`;
  }
}
