/**
 * 「ほかの会計ソフトからの引き継ぎ」 (10-settings-and-setup §3.2): what a company brings over from its
 * old software, in the order it has to be done. Each state is derived from the book; only 「不要」 is
 * stored, on `Company.setupGuide` with the steps checked by hand.
 */
import {
  ACCUMULATED_DEPRECIATION_CODE,
  isDepreciableAccount,
  isFoundingYear,
  PAYABLE_ACCOUNT_CODE,
  RECEIVABLE_ACCOUNT_CODE,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { carriedTradeCutoff } from "./carried-trades";
import { fromDbDate, toDbDate } from "./dates";
import { loadAssetReconciliation } from "./fixed-assets";
import { activeJournalImport } from "./journal-import";
import { loadOpeningBalance } from "./opening-balance";
import { loadPriorPayPeople } from "./prior-pay";
import { listAccounts } from "./settings";
import { readPreBookTax, requireCompanyRow } from "./settings-read";
import { enabledFeatures } from "./company-features";

export const HANDOVER_STEP_KEYS = [
  "handover-journal",
  "handover-opening",
  "handover-trades",
  "handover-assets",
  "handover-pre-book",
  "handover-payroll",
] as const;
export type HandoverStepKey = (typeof HANDOVER_STEP_KEYS)[number];

export function isHandoverStepKey(value: unknown): value is HandoverStepKey {
  return (HANDOVER_STEP_KEYS as readonly unknown[]).includes(value);
}

/** 売掛金・未収入金・買掛金・未払金: what 売掛金・買掛金の引き継ぎ registers trades for. */
const TRADE_ACCOUNT_CODES = [RECEIVABLE_ACCOUNT_CODE, "1250", "2000", PAYABLE_ACCOUNT_CODE];

export interface HandoverFacts {
  /** The books start in the founding year: only 仕訳 and 給与 can come from other software. */
  founding: boolean;
  journal: { throughDate: CalendarDate; entryCount: number } | null;
  hasOpening: boolean;
  /** `any`: a balance or a carried trade exists. `remaining`: what no carried trade explains. */
  trades: { any: boolean; remaining: Money };
  /** `any`: 固定資産 in the opening balance or carried into 固定資産台帳. */
  assets: { any: boolean; matched: boolean; difference: bigint };
  /** The years before the book that 消費税の判定 reads, those without sales yet, and 繰越欠損金. */
  preBook: { years: number[]; missing: number[]; losses: number };
  /** People with 導入前の給与, and those still without it; `null` without the payroll feature. */
  payroll: { registered: number; missing: number } | null;
}

/** `waiting`: 開始残高 comes first. `unneeded`: the book has nothing to bring over. `skipped`: 不要 by hand. */
export type HandoverStatus = "open" | "waiting" | "done" | "unneeded" | "skipped";

export interface HandoverStep {
  key: HandoverStepKey;
  title: string;
  href: string;
  cta: string;
  status: HandoverStatus;
}

export interface Handover {
  facts: HandoverFacts;
  steps: HandoverStep[];
  /** Steps still to do, the waiting ones included. */
  left: number;
}

const STEP_TEXT: Record<HandoverStepKey, { title: string; href: string; cta: string }> = {
  "handover-journal": { title: "仕訳と残高試算表", href: "/imports/journal", cta: "取り込む" },
  "handover-opening": {
    title: "開始残高",
    href: "/settings/fiscal-years/opening",
    cta: "登録する",
  },
  "handover-trades": {
    title: "売掛金・買掛金",
    href: "/settings/fiscal-years/carried-trades",
    cta: "登録する",
  },
  "handover-assets": { title: "固定資産", href: "/closing/assets?from=handover", cta: "登録する" },
  "handover-pre-book": {
    title: "導入前の期の売上と繰越欠損金",
    href: "/settings/fiscal-years/pre-book",
    cta: "登録する",
  },
  "handover-payroll": {
    title: "導入前の給与",
    href: "/payroll/settings/prior-pay",
    cta: "取り込む",
  },
};

function derivedStatus(key: HandoverStepKey, facts: HandoverFacts): HandoverStatus {
  switch (key) {
    case "handover-journal":
      return facts.journal ? "done" : "open";
    case "handover-opening":
      return facts.hasOpening ? "done" : "open";
    case "handover-trades":
      if (!facts.hasOpening) return "waiting";
      if (!facts.trades.any) return "unneeded";
      return facts.trades.remaining === 0n ? "done" : "open";
    case "handover-assets":
      if (!facts.hasOpening) return "waiting";
      if (!facts.assets.any) return "unneeded";
      return facts.assets.matched ? "done" : "open";
    case "handover-pre-book":
      if (facts.preBook.years.length === 0) return "unneeded";
      return facts.preBook.missing.length === 0 ? "done" : "open";
    case "handover-payroll":
      if (facts.payroll?.missing) return "open";
      return facts.payroll?.registered ? "done" : "unneeded";
  }
}

export function buildHandover(
  facts: HandoverFacts,
  skipped: Partial<Record<HandoverStepKey, unknown>>,
): Handover {
  const keys = HANDOVER_STEP_KEYS.filter((key) =>
    key === "handover-payroll"
      ? facts.payroll !== null
      : !facts.founding || key === "handover-journal",
  );
  const steps = keys.map((key): HandoverStep => {
    const derived = derivedStatus(key, facts);
    const open = derived === "open" || derived === "waiting";
    return { key, ...STEP_TEXT[key], status: open && skipped[key] ? "skipped" : derived };
  });
  return {
    facts,
    steps,
    left: steps.filter((step) => step.status === "open" || step.status === "waiting").length,
  };
}

/**
 * The trade accounts on the day the old software ends, and what the carried trades explain of them.
 * A card's 未払金 is a 口座, not a trade.
 */
async function loadTradeBalances(
  db: Db,
  openingLines: Awaited<ReturnType<typeof loadOpeningBalance>>["lines"],
): Promise<HandoverFacts["trades"]> {
  const accounts = await db.account.findMany({
    where: { code: { in: TRADE_ACCOUNT_CODES } },
    select: { id: true, kind: true },
  });
  const ids = accounts.map((account) => account.id);
  const cutoff = await carriedTradeCutoff(db);
  const [posted, carried, wallets] = await Promise.all([
    cutoff.imported
      ? db.journalLine.groupBy({
          by: ["accountId", "subAccountId", "side"],
          where: {
            accountId: { in: ids },
            journalEntry: {
              entryDate: { gte: toDbDate(cutoff.start), lte: toDbDate(cutoff.date) },
            },
          },
          _sum: { amount: true },
        })
      : null,
    db.manualOpenTrade.groupBy({
      by: ["accountId"],
      where: {
        accountId: { in: ids },
        journalEntryId: null,
        cancelEntryId: null,
        voidedAt: null,
      },
      _sum: { amount: true },
    }),
    db.wallet.findMany({
      where: { accountId: { in: ids } },
      select: { accountId: true, subAccountId: true },
    }),
  ]);
  const key = (row: { accountId: string; subAccountId?: string | null }) =>
    `${row.accountId}:${row.subAccountId ?? ""}`;
  const walletKeys = new Set(wallets.map(key));
  const lines = (
    posted ? posted.map((row) => ({ ...row, amount: row._sum.amount ?? 0n })) : openingLines
  ).filter((line) => !walletKeys.has(key(line)));
  let any = false;
  let remaining = 0n;
  for (const account of accounts) {
    const side = account.kind === "asset" ? "debit" : "credit";
    const amount = lines
      .filter((line) => line.accountId === account.id)
      .reduce((sum, line) => sum + (line.side === side ? line.amount : -line.amount), 0n);
    const explained = carried.find((row) => row.accountId === account.id)?._sum.amount ?? 0n;
    const difference = amount - explained;
    any ||= amount !== 0n || explained !== 0n;
    remaining += difference < 0n ? -difference : difference;
  }
  return { any, remaining };
}

async function loadAssetState(
  db: Db,
  openingLines: Awaited<ReturnType<typeof loadOpeningBalance>>["lines"],
): Promise<HandoverFacts["assets"]> {
  const accounts = (await listAccounts(db)).filter(
    (account) => isDepreciableAccount(account) || account.code === ACCUMULATED_DEPRECIATION_CODE,
  );
  const ids = new Set(accounts.map((account) => account.id));
  // `null`: nothing carried into the ledger yet.
  const reconciliation = await loadAssetReconciliation(db);
  const any = reconciliation !== null || openingLines.some((line) => ids.has(line.accountId));
  const differences = reconciliation
    ? reconciliation.rows.map((row) => row.difference)
    : [...ids].map((id) =>
        openingLines.reduce(
          (sum, line) =>
            line.accountId !== id
              ? sum
              : sum + (line.side === "debit" ? line.amount : -line.amount),
          0n,
        ),
      );
  const difference = differences.reduce(
    (sum, amount) => sum + (amount < 0n ? -amount : amount),
    0n,
  );
  return { any, matched: reconciliation?.matched ?? !any, difference };
}

/**
 * The facts of the hand-over, or `null` before the first fiscal year. 導入前の給与 only for the
 * people who handle 給与: nobody else is told how many are registered.
 */
export async function loadHandoverFacts(
  db: Db,
  viewer: { payroll: boolean },
): Promise<HandoverFacts | null> {
  const company = await requireCompanyRow(db);
  const [first, journal, payroll] = await Promise.all([
    db.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { no: true, startDate: true } }),
    activeJournalImport(db),
    viewer.payroll && enabledFeatures(company).payroll ? loadPriorPayPeople(db) : null,
  ]);
  if (!first) return null;
  const startDate = fromDbDate(first.startDate);
  const { years: saved, losses } = readPreBookTax(company.preBookTax);
  // 基準期間 is two years back, 特定期間 the year before (10 §4.2).
  const years = [first.no - 2, first.no - 1].filter((no) => no >= 1);
  const facts: HandoverFacts = {
    founding: isFoundingYear({ no: first.no, startDate }, fromDbDate(company.foundedOn)),
    journal: journal && {
      throughDate: fromDbDate(journal.throughDate),
      entryCount: journal.entryCount,
    },
    hasOpening: false,
    trades: { any: false, remaining: 0n },
    assets: { any: false, matched: true, difference: 0n },
    preBook: {
      years,
      missing: years.filter((no) => !saved.some((year) => year.no === no)),
      losses: losses.length,
    },
    payroll: payroll && {
      registered: payroll.filter((person) => person.rows > 0).length,
      missing: payroll.filter((person) => person.missing).length,
    },
  };
  if (facts.founding) return facts;
  const opening = await loadOpeningBalance(db);
  if (!opening.entryId) return facts;
  const [trades, assets] = await Promise.all([
    loadTradeBalances(db, opening.lines),
    loadAssetState(db, opening.lines),
  ]);
  return { ...facts, hasOpening: true, trades, assets };
}
