import type { Prisma, PrismaClient } from "./prisma";
import type { Db } from "./audit";

export type Tx = Prisma.TransactionClient;

export const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

/**
 * Runs `fn` in a transaction: a new one for a client, or the caller's when `db` already is a
 * transaction (so writes compose, e.g. the setup creating several wallets at once).
 */
export async function runInTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if ("$transaction" in db) return db.$transaction(fn, TRANSACTION_OPTIONS);
  return fn(db);
}

/**
 * True outside any transaction: what was written before is committed, so a call to another service
 * may follow. `$transaction` does not tell, since Prisma's transaction client has it too (nested).
 */
export function isCommitted(db: Db): db is PrismaClient {
  return "$connect" in db;
}

/** Advisory lock keys (transaction-scoped) for writes that must not race. */
const LOCK_KEYS = {
  /** The single company row and the setup progress stored on it. */
  company: 7_301_001,
  /** Fiscal year creation (numbering of 第 n 期 and contiguous periods). */
  fiscalYears: 7_301_002,
  /** Standard data (tax categories, rules, segments, the chart). */
  standardData: 7_301_003,
  /** Payroll: confirming a pay run, posting or completing its payments (22-payroll §5.1). */
  payroll: 7_301_004,
  /** Bank API connections (one bank account belongs to one wallet, 19-bank-api §1.1). */
  bankLinks: 7_301_005,
  /** Users: who can sign in and their roles; keeps one active 管理者 at least (23 §4). */
  users: 7_301_006,
  /** 立替精算: making (or turning back on) 未払金〔立替精算〕 on the first submission (23 §5.1). */
  expenses: 7_301_007,
  nihoApp: 7_301_008,
  /** Creates or reactivates the standard cash and owner wallets (10-settings-and-setup §3). */
  walletDefaults: 7_301_009,
  cashPlan: 7_301_239,
  segmentAllocation: 7_301_197,
  notifications: 7_301_010,
  chat: 7_301_240,
  mailSender: 7_301_242,
  expenseReports: 7_301_011,
  initialLaborInsurance: 7_301_012,
  partners: 7_301_210,
  serviceContracts: 7_301_238,
  paymentRequests: 7_301_230,
  transferBatches: 7_301_211,
  changes: 7_301_013,
  customerImport: 7_301_016,
  dealProfit: 7_301_015,
  invoiceItems: 7_301_241,
  dealStages: 7_301_014,
} as const;

export type SettingsLock = keyof typeof LOCK_KEYS;

/** Takes a transaction-scoped advisory lock: concurrent writers of the same kind wait in turn. */
export async function lockSettings(tx: Tx, lock: SettingsLock): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${LOCK_KEYS[lock]}::bigint)::text AS "locked"`;
}
