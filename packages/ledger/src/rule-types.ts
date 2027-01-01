import { formatYen, type Money } from "./money";
import type { Side } from "./types";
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

export function isBlank(value: string | null): boolean {
  return value === null || value.trim() === "";
}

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
  if (match.nihoAppCategory) parts.push(`連携元の区分「${match.nihoAppCategory}」`);
  if (!isBlank(match.counterpartyContains)) parts.push(`振込人に「${match.counterpartyContains}」`);
  if (match.sign) parts.push(match.sign === "in" ? "入金" : "出金");
  const { amountMin: min, amountMax: max } = match;
  if (min !== null && max !== null) parts.push(`${formatYen(min)}〜${formatYen(max)}`);
  else if (min !== null) parts.push(`${formatYen(min)} 以上`);
  else if (max !== null) parts.push(`${formatYen(max)} 以下`);
  return parts.length > 0 ? parts.join(" · ") : "条件なし";
}
