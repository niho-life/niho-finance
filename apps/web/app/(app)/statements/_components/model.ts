import type {
  EntryFormOptions,
  ExpenseScheduleInput,
  StatementRow,
  UsableEntryTemplate,
} from "@niho-finance/db";
import {
  addDays,
  SEGMENT_REQUIRED_KINDS,
  allowedStatementAccount,
  descriptionKey,
  displayDate,
  firstOpenDate,
  formatYen,
  parseYenInput,
  getTaxCategory,
  statementDirection,
  taxCategoryCodeOn,
  walletAccountIdsOf,
  type AccountKind,
  type CalendarDate,
  type Side,
  type StatementDirection,
  type TransferCandidate,
} from "@niho-finance/ledger";

/*
 * The client side of /statements (15 §3–§9): rows as the page passes them (money as text: bigint
 * stays on the server), the draft each pending row keeps until it is settled, and the pure helpers
 * the row, the dialogs and the keyboard share.
 */

export type ClientCandidate = Omit<TransferCandidate, "amount"> & { amount: string };

export type ClientStatementRow = Omit<StatementRow, "amount" | "candidates" | "settledAt"> & {
  /** Signed: money into the wallet is positive. */
  amount: string;
  candidates: ClientCandidate[];
};

/** The choices of the dialogs (from `loadEntryFormOptions`). */
export type StatementOptions = Pick<
  EntryFormOptions,
  | "accounts"
  | "subAccounts"
  | "taxCategories"
  | "partners"
  | "segments"
  | "showSegments"
  | "wallets"
  | "fiscalYears"
> & { entryTemplates?: UsableEntryTemplate[] };

export type Account = StatementOptions["accounts"][number];

/** What the row will do with Enter. */
export type DraftMode = "register" | "transfer" | "ignore";

/**
 * The chips of a pending row as the owner leaves them: they start from the suggestion and stay in
 * the browser until the row is settled (15 §4).
 */
export interface RowDraft {
  schedule?: ExpenseScheduleInput | undefined;
  mode: DraftMode;
  subAccountId?: string;
  accountId: string;
  taxCategoryCode: string;
  partnerId: string;
  dealId?: string;
  segmentId: string;
  /** The entry's 摘要. */
  description: string;
  transferToWalletId: string;
  /** `txn:<id>` / `entry:<id>`: the candidate to link; "" → only the wallet. */
  counterpart: string;
  ignoredReason: string;
  /** The owner changed a chip: the rule's hit is not counted. */
  edited: boolean;
  /** Fields chosen by hand: a new 科目 no longer refills them (11 §4). */
  touched: { taxCategoryCode: boolean; segmentId: boolean };
}

export type ChipField = "account" | "taxCategory" | "partner" | "segment";

export function amountOf(row: { amount: string }): bigint {
  return BigInt(row.amount);
}

export function directionOf(
  row: Pick<ClientStatementRow, "amount" | "nihoAppHint" | "cardRefund">,
): StatementDirection {
  return statementDirection(amountOf(row), row.nihoAppHint?.salesRefund || !!row.cardRefund);
}

export { shortDate, signedAmount } from "../../actions/row-format";
export function accountReason(
  row: Pick<ClientStatementRow, "suggestion">,
  draft: Pick<RowDraft, "accountId">,
): string | undefined {
  const suggestion = row.suggestion;
  if (!suggestion || !draft.accountId || draft.accountId !== suggestion.accountId) return;
  const evidence = suggestion.accountEvidence;
  switch (evidence?.source) {
    case "rule":
      return `ルール「${evidence.label}」`;
    case "recurring":
      return `定期取引「${evidence.label}」`;
    case "history":
      return `同じ摘要の明細 ${displayDate(evidence.date)}`;
    case "book":
      return `${evidence.sourceKind === "import" ? "引き継いだ仕訳" : "登録した取引"} ${displayDate(evidence.date)}`;
    case "partner":
      return `取引先の前回の仕訳 ${displayDate(evidence.date)}`;
    case "general":
      return `一般的な摘要「${evidence.label}」`;
    case undefined:
      if (suggestion.sources.account === "partner") return "取引先の既定";
      if (suggestion.sources.account === "rule") return "ルール";
      return;
  }
}

export function initialDraft(row: ClientStatementRow): RowDraft {
  const suggestion = row.suggestion;
  const refund = row.cardRefund?.lines[0];
  const candidate = suggestion?.candidate;
  return {
    mode: amountOf(row) === 0n ? "ignore" : (suggestion?.mode ?? "register"),
    accountId: refund?.accountId ?? suggestion?.accountId ?? "",
    taxCategoryCode: refund?.taxCategoryCode ?? suggestion?.taxCategoryCode ?? "",
    partnerId: row.cardRefund?.partnerId ?? suggestion?.partnerId ?? "",
    segmentId: refund?.segmentId ?? suggestion?.segmentId ?? "",
    description: suggestion?.description ?? row.descriptionRaw.slice(0, 200),
    transferToWalletId: suggestion?.transferToWalletId ?? "",
    counterpart: candidate ? `${candidate.kind}:${candidate.id}` : "",
    ignoredReason: suggestion?.ignoredReason ?? "",
    edited: false,
    touched: { taxCategoryCode: !!refund, segmentId: !!refund },
  };
}

/** A tax category fits the line: 入金 → 売上側 or 対象外, 出金 → 仕入側 or 対象外. */
export function taxFits(code: string | null | undefined, direction: StatementDirection): boolean {
  if (!code) return false;
  const category = getTaxCategory(code);
  if (!category) return false;
  return (
    category.direction === "none" ||
    category.direction === (direction === "in" ? "sales" : "purchase")
  );
}

const KIND_ORDER: Readonly<Record<StatementDirection, readonly AccountKind[]>> = {
  out: ["expense", "asset", "liability"],
  in: ["revenue", "asset", "liability", "equity"],
};

/**
 * The accounts a line can be registered to (15 §5): 出金 費用 → 現預金以外の資産 → 負債, 入金 収益 →
 * 資産 → 負債 → 純資産. Wallets' accounts, cash and 仮受・仮払 are left out (money between wallets
 * is a transfer).
 */
export function accountChoices(
  direction: StatementDirection,
  options: Pick<StatementOptions, "accounts" | "wallets">,
): { kind: AccountKind; accounts: Account[] }[] {
  const walletAccountIds = walletAccountIdsOf(options.wallets);
  const usable = options.accounts.filter((account) =>
    allowedStatementAccount(account, direction, walletAccountIds),
  );
  return KIND_ORDER[direction]
    .map((kind) => ({ kind, accounts: usable.filter((account) => account.kind === kind) }))
    .filter((group) => group.accounts.length > 0);
}

/** The 税区分 an account gives a line of this date (02 §3); `null` when none fits the direction. */
export function accountTaxOn(
  account: Account | undefined,
  direction: StatementDirection,
  date: string,
): string | null {
  const code = account?.defaultTaxCategoryCode ?? null;
  return taxFits(code, direction)
    ? taxCategoryCodeOn(code, { date, origin: "default", accountCode: account?.code })
    : null;
}

/** A new 科目: the 税区分 and セグメント not chosen by hand follow its defaults (11 §4). */
export function withAccount(
  draft: RowDraft,
  accountId: string,
  context: {
    date: CalendarDate;
    direction: StatementDirection;
    accounts: ReadonlyMap<string, Account>;
    walletSegmentId: string | null;
  },
): RowDraft {
  const account = context.accounts.get(accountId);
  const next: RowDraft = { ...draft, accountId, schedule: undefined };
  if (!draft.touched.taxCategoryCode) {
    next.taxCategoryCode =
      accountTaxOn(account, context.direction, context.date) ?? next.taxCategoryCode;
  }
  if (!draft.touched.segmentId) {
    const segment = account?.defaultSegmentId ?? context.walletSegmentId;
    if (segment) next.segmentId = segment;
  }
  return next;
}

/** Names for the chips and the dialogs. */
export interface Lookups {
  accounts: Map<string, Account>;
  showSegments: boolean;
  taxCategories: Map<string, string>;
  partners: Map<string, string>;
  segments: Map<string, string>;
  wallets: Map<string, StatementOptions["wallets"][number]>;
}

export function buildLookups(options: StatementOptions): Lookups {
  return {
    showSegments: options.showSegments,
    accounts: new Map(options.accounts.map((account) => [account.id, account])),
    taxCategories: new Map(options.taxCategories.map((category) => [category.code, category.name])),
    partners: new Map(options.partners.map((partner) => [partner.id, partner.name])),
    segments: new Map(options.segments.map((segment) => [segment.id, segment.name])),
    wallets: new Map(options.wallets.map((wallet) => [wallet.id, wallet])),
  };
}

/** What Enter does on a pending row (15 §5). */
export type PrimaryPlan =
  | { kind: "register" }
  | { kind: "split" }
  | { kind: "edit"; focus: "account" | "taxCategory" | "segment" }
  | { kind: "transfer"; counterpart: string }
  | { kind: "transferDialog" }
  | { kind: "ignore" };

export function needsSegment(lookups: Lookups, accountId: string) {
  return (
    lookups.showSegments && SEGMENT_REQUIRED_KINDS.has(lookups.accounts.get(accountId)?.kind ?? "")
  );
}

export function primaryPlan(
  row: ClientStatementRow,
  draft: RowDraft,
  lookups: Lookups,
): PrimaryPlan {
  if (amountOf(row) === 0n || draft.mode === "ignore") return { kind: "ignore" };
  if (draft.mode === "transfer") {
    if (draft.counterpart) return { kind: "transfer", counterpart: draft.counterpart };
    // A rule's 振替 without a candidate posts to the wallet alone (15 §8), so does a recurring
    // item's (its other wallet is set, 21-cashflow §10.6); otherwise the dialog.
    const decided = row.suggestion?.sources.transfer;
    const fromRule = !draft.edited && (decided === "rule" || decided === "recurring");
    if (draft.transferToWalletId && fromRule) {
      return { kind: "transfer", counterpart: `wallet:${draft.transferToWalletId}` };
    }
    return { kind: "transferDialog" };
  }
  if (!draft.edited && (row.suggestion?.splitTemplate || (row.cardRefund?.lines.length ?? 0) > 1))
    return { kind: "split" };
  if (!draft.accountId) return { kind: "edit", focus: "account" };
  if (!draft.taxCategoryCode) return { kind: "edit", focus: "taxCategory" };
  if (!draft.segmentId && needsSegment(lookups, draft.accountId))
    return { kind: "edit", focus: "segment" };
  return { kind: "register" };
}

export function settlesImmediately(plan: PrimaryPlan) {
  return plan.kind === "register" || plan.kind === "transfer" || plan.kind === "ignore";
}

export const PRIMARY_LABELS: Readonly<Record<DraftMode, string>> = {
  register: "登録",
  transfer: "振替",
  ignore: "無視",
};

/** The rule that made the chips, while the owner has not changed them (its hit is counted). */
export function ruleIdOf(row: ClientStatementRow, draft: RowDraft): string {
  return !draft.edited && row.suggestion?.source === "rule" ? (row.suggestion.ruleId ?? "") : "";
}

/** The input of 登録 with the row's chips (one line: the whole amount). */
export function registerInput(row: ClientStatementRow, draft: RowDraft, bulk = false) {
  return {
    description: draft.description,
    partnerId: draft.partnerId,
    ruleId: bulk ? "" : ruleIdOf(row, draft),
    lines: [
      {
        accountId: draft.accountId,
        schedule: bulk ? undefined : draft.schedule,
        subAccountId: draft.subAccountId ?? "",
        amount: "",
        taxCategoryCode: draft.taxCategoryCode,
        segmentId: draft.segmentId,
        partnerId: "",
        description: "",
      },
    ],
  };
}

/** Where a server error of a row belongs (15 §5: under the chips). */
/** A transfer counts towards the suggested rule only when the same destination is chosen. */
export function transferInput(
  row: ClientStatementRow,
  draft: RowDraft,
  counterpart: string,
  fee: string,
) {
  const fromRule =
    !draft.edited &&
    row.suggestion?.source === "rule" &&
    row.suggestion.mode === "transfer" &&
    (counterpart === draft.counterpart || counterpart === `wallet:${draft.transferToWalletId}`);
  return { counterpart, fee, ruleId: fromRule ? (row.suggestion?.ruleId ?? "") : "" };
}

export const ROW_ERROR_LABELS: Readonly<Record<string, string>> = {
  "lines.0.accountId": "科目",
  "lines.0.taxCategoryCode": "税区分",
  "lines.0.segmentId": "セグメント",
  "lines.0.partnerId": "取引先",
  partnerId: "取引先",
  description: "摘要",
  counterpart: "相手",
  fee: "手数料",
};

export const CHIP_ERROR_FIELDS: Readonly<Record<ChipField, string>> = {
  account: "lines.0.accountId",
  taxCategory: "lines.0.taxCategoryCode",
  partner: "lines.0.partnerId",
  segment: "lines.0.segmentId",
};

/**
 * 「摘要に含む」 proposed by 「ルールにする」 (15 §5): the description in NFKC without digits and
 * dates, spaces collapsed. Bank prefixes like 「振込」 stay: the owner can shorten it.
 */
export function ruleKeyText(description: string): string {
  const text = description
    .normalize("NFKC")
    .replace(/\d{1,4}[/.\-年]\d{1,2}([/.\-月]\d{1,2}日?)?/gu, " ")
    .replace(/\d+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return text === "" || descriptionKey(text) === ""
    ? description.trim().slice(0, 100)
    : text.slice(0, 100);
}

/** The date a reversal gets: the line's date, or the first open date when it is closed (11 §5). */
export function reversalDateOf(
  date: CalendarDate,
  fiscalYears: StatementOptions["fiscalYears"],
): CalendarDate {
  const year = fiscalYears.find((item) => item.startDate <= date && item.endDate >= date);
  if (!year?.lockedThrough || date > year.lockedThrough) return date;
  return firstOpenDate(year) ?? addDays(year.lockedThrough, 1);
}

export type BulkDirection = "in" | "out";
export function bulkTargets(
  rows: ClientStatementRow[],
  years: StatementOptions["fiscalYears"],
  direction: BulkDirection | "",
) {
  const excluded = new Map<string, number>();
  const eligible: Record<BulkDirection, ClientStatementRow[]> = { in: [], out: [] };
  for (const row of rows) {
    const year = years.find((year) => year.startDate <= row.txnDate && row.txnDate <= year.endDate);
    let reason = "";
    if (row.status === "ignored") reason = "無視";
    else if (row.status !== "pending") reason = row.status === "transfer" ? "振替" : "登録済み";
    else if (
      !year ||
      year.status !== "open" ||
      (year.lockedThrough && row.txnDate <= year.lockedThrough)
    )
      reason = "締め済み・期間外";
    else if (!row.walletActive) reason = "無効口座";
    else if (amountOf(row) === 0n) reason = "金額 0 円";
    else if (
      row.bulkMatch ||
      row.candidates.length ||
      row.nihoAppBankCandidates?.length ||
      row.nihoAppSales ||
      row.nihoAppCorrection ||
      row.nihoAppBankMatch === "changed" ||
      row.nihoAppBankMatch === "cancelled"
    )
      reason = "照合候補・個別確認";
    if (reason) excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
    else eligible[amountOf(row) > 0n ? "in" : "out"].push(row);
  }
  const counts = { in: eligible.in.length, out: eligible.out.length };
  // One account fits one direction only: start with the one that has more lines.
  const chosen = direction || (counts.in > counts.out ? "in" : "out");
  return { targets: eligible[chosen], excluded, counts, direction: chosen };
}

type SplitAmount = {
  amount: string;
  automatic?: boolean;
  side?: Side;
};

export function splitTotals(lines: readonly SplitAmount[], amount: bigint) {
  const side = amount < 0n ? "debit" : "credit";
  const values = lines.map((line) => parseYenInput(line.amount));
  const total = values.reduce<bigint>(
    (sum, value, index) =>
      sum + (lines[index]?.side && lines[index]?.side !== side ? -(value ?? 0n) : (value ?? 0n)),
    0n,
  );
  return {
    total,
    difference: (amount < 0n ? -amount : amount) - total,
    complete: values.every((value) => value !== null && value > 0n),
  };
}

export function fillSplitRemainder<T extends SplitAmount>(lines: T[], amount: bigint): T[] {
  lines = lines.map((line) => (line.automatic ? { ...line, amount: "", automatic: false } : line));
  const blanks = lines.filter((line) => !line.amount.trim());
  if (blanks.length !== 1) return lines;
  const blank = blanks[0]!;
  const { difference, complete } = splitTotals(
    lines.filter((line) => line !== blank),
    amount,
  );
  const remainder =
    blank.side && blank.side !== (amount < 0n ? "debit" : "credit") ? -difference : difference;
  if (!complete || remainder <= 0n) return lines;
  return lines.map((line) =>
    line === blank ? { ...line, amount: formatYen(remainder), automatic: true } : line,
  );
}
