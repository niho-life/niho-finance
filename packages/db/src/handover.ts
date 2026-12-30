/**
 * 「ほかの会計ソフトからの引き継ぎ」 (10-settings-and-setup §3.2): what a company brings over from its
 * old software, in the order it has to be done. Each state is derived from the book; only 「不要」 is
 * stored, on `Company.setupGuide` with the steps checked by hand.
 */
import {
  ACCUMULATED_DEPRECIATION_CODE,
  isDepreciableAccount,
  isFoundingYear,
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
import { listAccounts, readPreBookTax, requireCompanyRow } from "./settings";

export const HANDOVER_STEP_KEYS = [
  "handover-journal",
  "handover-opening",
  "handover-trades",
  "handover-assets",
  "handover-pre-book",
] as const;
export type HandoverStepKey = (typeof HANDOVER_STEP_KEYS)[number];

export function isHandoverStepKey(value: unknown): value is HandoverStepKey {
  return (HANDOVER_STEP_KEYS as readonly unknown[]).includes(value);
}

/** 買掛金. 未払金 also holds cards, which are carried as 口座. */
const TRADE_ACCOUNT_CODES = [RECEIVABLE_ACCOUNT_CODE, "2000"];

export interface HandoverFacts {
  /** The books start in the founding year: only 仕訳 can come from other software. */
  founding: boolean;
  journal: { throughDate: CalendarDate; entryCount: number } | null;
  hasOpening: boolean;
  /** 売掛金・買掛金 in the balance, and what no carried trade explains yet. */
  trades: { balance: Money; remaining: Money };
  /** 固定資産 in the opening balance, and whether 固定資産台帳 agrees with it. */
  assets: { hasBalance: boolean; matched: boolean };
  /** Years before the book exist, and whether they are saved. */
  preBook: { exists: boolean; saved: boolean };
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
  "handover-assets": { title: "固定資産", href: "/closing/assets", cta: "登録する" },
  "handover-pre-book": {
    title: "導入前の期の売上と繰越欠損金",
    href: "/settings/fiscal-years/pre-book",
    cta: "登録する",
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
      if (facts.trades.balance === 0n) return "unneeded";
      return facts.trades.remaining === 0n ? "done" : "open";
    case "handover-assets":
      if (!facts.hasOpening) return "waiting";
      if (!facts.assets.hasBalance) return "unneeded";
      return facts.assets.matched ? "done" : "open";
    case "handover-pre-book":
      if (!facts.preBook.exists) return "unneeded";
      return facts.preBook.saved ? "done" : "open";
  }
}

export function buildHandover(
  facts: HandoverFacts,
  skipped: Partial<Record<HandoverStepKey, unknown>>,
): Handover {
  const keys = facts.founding ? HANDOVER_STEP_KEYS.slice(0, 1) : HANDOVER_STEP_KEYS;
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

/** 売掛金・買掛金 on the day the old software ends, and what the carried trades explain of it. */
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
  const [posted, carried] = await Promise.all([
    cutoff.imported
      ? db.journalLine.groupBy({
          by: ["accountId", "side"],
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
  ]);
  const lines = posted
    ? posted.map((row) => ({ ...row, amount: row._sum.amount ?? 0n }))
    : openingLines;
  let balance = 0n;
  let remaining = 0n;
  for (const account of accounts) {
    const side = account.kind === "asset" ? "debit" : "credit";
    const amount = lines
      .filter((line) => line.accountId === account.id)
      .reduce((sum, line) => sum + (line.side === side ? line.amount : -line.amount), 0n);
    const explained = carried.find((row) => row.accountId === account.id)?._sum.amount ?? 0n;
    const difference = amount - explained;
    balance += amount < 0n ? -amount : amount;
    remaining += difference < 0n ? -difference : difference;
  }
  return { balance, remaining };
}

async function loadAssetState(
  db: Db,
  openingLines: Awaited<ReturnType<typeof loadOpeningBalance>>["lines"],
): Promise<HandoverFacts["assets"]> {
  const accounts = (await listAccounts(db)).filter(
    (account) => isDepreciableAccount(account) || account.code === ACCUMULATED_DEPRECIATION_CODE,
  );
  const ids = new Set(accounts.map((account) => account.id));
  if (!openingLines.some((line) => ids.has(line.accountId)))
    return { hasBalance: false, matched: true };
  return { hasBalance: true, matched: (await loadAssetReconciliation(db))?.matched ?? false };
}

/** The facts of the hand-over, or `null` before the first fiscal year. */
export async function loadHandoverFacts(db: Db): Promise<HandoverFacts | null> {
  const [company, first, journal] = await Promise.all([
    requireCompanyRow(db),
    db.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { no: true, startDate: true } }),
    activeJournalImport(db),
  ]);
  if (!first) return null;
  const startDate = fromDbDate(first.startDate);
  const facts: HandoverFacts = {
    founding: isFoundingYear({ no: first.no, startDate }, fromDbDate(company.foundedOn)),
    journal: journal && {
      throughDate: fromDbDate(journal.throughDate),
      entryCount: journal.entryCount,
    },
    hasOpening: false,
    trades: { balance: 0n, remaining: 0n },
    assets: { hasBalance: false, matched: true },
    preBook: { exists: first.no > 1, saved: readPreBookTax(company.preBookTax).years.length > 0 },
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
