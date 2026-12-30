import { postedYearEndDelta } from "./year-end-self-service";
import {
  writeZenginTransfer,
  ZENGIN_TRANSFER_KINDS,
  type ZenginAccount,
  type ZenginSender,
  type ZenginTransferKind,
} from "@niho-finance/importers";
import type { CalendarDate } from "@niho-finance/ledger";
import banks from "zengin-code";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { personalDataCipher } from "./crypto";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { loadExpenseOverview } from "./expenses";
import { newId } from "./ids";
import { tradeOrigin } from "./trade-origin";
import { listManualOpenTrades } from "./manual-trades";
import { normalizeTransferKana, readPartnerBankAccount } from "./partner-directory";
import { payableFeePreview } from "./payable-withholding";
import { listPayables } from "./payables";
import { getPayrollRun } from "./payroll";
import { getBonusRun } from "./payroll-yearend";
import { Prisma } from "./prisma";
import { idField, optionalIdField, positiveYen, requiredDate } from "./schemas";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const holder = (length: number) =>
  z
    .string()
    .trim()
    .transform(normalizeTransferKana)
    .pipe(
      z
        .string()
        .max(length)
        .regex(/^[0-9A-Z .()\-ｦ-ﾟ]+$/, "口座名義のカナを確認してください"),
    );
const senderSchema = z.object({
  clientCode: z.string().regex(/^\d{10}$/, "委託者コードは半角数字 10 桁です"),
  bankCode: z.string().regex(/^\d{4}$/, "金融機関コードは半角数字 4 桁です"),
  branchCode: z.string().regex(/^\d{3}$/, "支店コードは半角数字 3 桁です"),
  accountType: z.enum(["ordinary", "checking"]),
  accountNumber: z.string().regex(/^\d{7}$/, "口座番号は半角数字 7 桁です"),
  holderKana: holder(40),
});
const transferPart = z.object({
  ref: z.string(),
  amount: z.string().regex(/^\d+$/),
  label: z.string(),
  registrationId: z.string().optional(),
  gross: z.string().optional(),
});
const storedPayload = z.object({
  file: z.string(),
  sender: senderSchema,
  transfers: z.array(z.array(transferPart)).optional(),
});
const batchInput = z.object({
  kind: z.enum(ZENGIN_TRANSFER_KINDS),
  runId: optionalIdField("支給"),
  refs: z.array(z.string().max(110)).min(1).max(999),
  requestKey: z.uuid(),
  walletId: idField("振込元"),
  transferDate: requiredDate("振込指定日"),
  expectedTotal: positiveYen("選択した振込額"),
  combine: z.boolean().default(true),
  expectedCount: z.number().int().positive().optional(),
  repeat: z.boolean().default(false),
  sender: senderSchema.optional(),
});
export type TransferBatchInput = z.input<typeof batchInput>;

interface TransferCandidate {
  ref: string;
  label: string;
  title?: string;
  dueOn: CalendarDate;
  amount: bigint;
  withholding?: bigint;
  recipient: ZenginAccount | null;
  claimantId?: string;
  registrationId?: string;
  gross?: bigint;
  problem: string | null;
  settingsHref: string;
}

const employeeBank = z.object({
  bankName: z.string(),
  bankBranch: z.string(),
  bankCode: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  branchCode: z
    .string()
    .regex(/^\d{3}$/)
    .optional(),
  bankType: z.enum(["ordinary", "current"]).default("ordinary"),
  bankNumber: z.string().regex(/^\d{7}$/),
  bankHolder: holder(30),
});

const transferTarget = (id: string) => ({ id, field: "transfer_batch" as const });
const employeeSettingsHref = (id: string) => `/payroll/employees/${encodeURIComponent(id)}`;
function withZenginBankNames<T extends ZenginAccount>(account: T): T {
  const bank = banks[account.bankCode];
  const branch = bank?.branches[account.branchCode];
  const name = (kana: string | undefined) => {
    if (!kana) return undefined;
    const normalized = normalizeTransferKana(kana);
    return /^[0-9A-Z .()\-ｦ-ﾟ]{1,15}$/.test(normalized) ? normalized : undefined;
  };
  return { ...account, bankKana: name(bank?.kana), branchKana: name(branch?.kana) };
}
const normalizeBankText = (name: string) => name.normalize("NFKC").replace(/\s/g, "").toUpperCase();

/** Match the master name and its formal bank suffix without guessing between institutions. */
export function matchesTransferBankName(
  input: string,
  bank: { name: string; kana: string; hira: string },
) {
  const text = normalizeBankText(input);
  const names = [bank.name, bank.kana, bank.hira];
  if (names.some((name) => normalizeBankText(name) === text)) return true;
  if (!text.endsWith("銀行")) return false;
  const name = normalizeBankText(bank.name);
  return (
    !/(銀行|信金|信用金庫|信組|信用組合|金庫|組合|農協|連合会)$/.test(name) &&
    text === `${name}銀行`
  );
}

async function employeeTransferAccount(db: Db, employeeId: string | null) {
  if (!employeeId) return null;
  const profile = await db.employeeProfile.findUnique({
    where: { employeeId },
    select: { bankEncrypted: true },
  });
  if (!profile?.bankEncrypted) return null;
  try {
    const data = employeeBank.parse(
      JSON.parse(
        personalDataCipher().decrypt(profile.bankEncrypted, {
          id: employeeId,
          field: "employee_bank_account",
        }),
      ),
    );
    const bankText = normalizeBankText(data.bankName);
    const branchText = normalizeBankText(data.bankBranch);
    const codesSpecified = data.bankCode !== undefined || data.branchCode !== undefined;
    const bank = codesSpecified
      ? data.bankCode
        ? banks[data.bankCode]
        : undefined
      : (banks[bankText] ??
        (() => {
          const matches = Object.values(banks).filter((item) =>
            matchesTransferBankName(bankText, item),
          );
          return matches.length === 1 ? matches[0] : undefined;
        })());
    const branch = bank
      ? codesSpecified
        ? data.branchCode
          ? bank.branches[data.branchCode]
          : undefined
        : (bank.branches[branchText] ??
          Object.values(bank.branches).find((item) =>
            [item.name, item.kana, `${item.name}支店`].some(
              (name) => normalizeBankText(name) === branchText,
            ),
          ))
      : undefined;
    if (
      codesSpecified &&
      (!bank ||
        !branch ||
        !matchesTransferBankName(data.bankName, bank) ||
        ![branch.name, branch.kana, `${branch.name}支店`].some(
          (name) => normalizeBankText(name) === branchText,
        ))
    ) {
      return null;
    }
    return bank && branch
      ? {
          bankCode: bank.code,
          branchCode: branch.code,
          accountType: data.bankType === "current" ? ("checking" as const) : ("ordinary" as const),
          accountNumber: data.bankNumber,
          holderKana: data.bankHolder,
        }
      : null;
  } catch {
    return null;
  }
}

async function partnerAccount(db: Db, id: string | null) {
  if (!id) return null;
  try {
    return await readPartnerBankAccount(db, id);
  } catch {
    return null;
  }
}

async function collectTransferCandidates(
  db: Db,
  kind: ZenginTransferKind,
  runId?: string | null,
  refs?: readonly string[],
): Promise<TransferCandidate[]> {
  const today = todayInJapan();
  const selected = refs ? new Set(refs) : null;
  const has = (ref: string) => !selected || selected.has(ref);
  if (kind !== "general") {
    const run = runId
      ? await (kind === "bonus" ? getBonusRun(db, runId) : getPayrollRun(db, runId))
      : null;
    if (!run) return [];
    const rows = await Promise.all(
      run.items.map(async (row) => {
        const delta = await postedYearEndDelta(
          db,
          kind === "bonus" ? "bonus" : "monthly",
          run.id,
          row.employeeId,
        );
        return { row, amount: row.result.netPay - delta };
      }),
    );
    const baseKind = kind === "bonus" ? "bonus" : "monthly";
    const payouts = await db.payrollPayout.findMany({
      where: { sourceKind: baseKind, sourceId: run.id, voidedAt: null },
      select: { employeeIds: true, yearEndRefundEmployeeIds: true },
    });
    const paidEmployees = new Set(
      payouts.flatMap(({ employeeIds }) =>
        Array.isArray(employeeIds)
          ? employeeIds.filter((id): id is string => typeof id === "string")
          : [],
      ),
    );
    const includedRefundEmployees = new Set(
      payouts.flatMap(({ yearEndRefundEmployeeIds }) =>
        Array.isArray(yearEndRefundEmployeeIds)
          ? yearEndRefundEmployeeIds.filter((id): id is string => typeof id === "string")
          : [],
      ),
    );
    const candidates = await Promise.all(
      rows
        .filter(
          ({ row, amount }) =>
            amount > 0n &&
            !paidEmployees.has(row.employeeId) &&
            has(`${kind}:${run.id}:${row.employeeId}`),
        )
        .map(async ({ row, amount }) => ({
          ref: `${kind}:${run.id}:${row.employeeId}`,
          label: row.name,
          dueOn: run.paymentDate,
          amount,
          recipient: await employeeTransferAccount(db, row.employeeId),
          problem: null,
          settingsHref: employeeSettingsHref(row.employeeId),
        })),
    );
    const yearEnds = await db.payrollYearEnd.findMany({
      where: {
        ...(kind === "bonus"
          ? { settledBonusRunId: run.id }
          : { settledRunId: run.id, settledBonusRunId: null }),
        difference: { lt: 0n },
        settlementEntry: { status: "posted" },
      },
      include: { employee: { select: { name: true } } },
    });
    for (const yearEnd of yearEnds) {
      const paid = paidEmployees.has(yearEnd.employeeId);
      const ref = `${kind}:${run.id}:${yearEnd.employeeId}:year-end:${yearEnd.id}`;
      if (paid && !includedRefundEmployees.has(yearEnd.employeeId) && has(ref))
        candidates.push({
          ref,
          label: `${yearEnd.employee.name} · 年末調整還付`,
          dueOn: run.paymentDate,
          amount: -yearEnd.difference,
          recipient: await employeeTransferAccount(db, yearEnd.employeeId),
          problem: null,
          settingsHref: employeeSettingsHref(yearEnd.employeeId),
        });
    }
    return candidates;
  }
  const [payables, manual, expense] = await Promise.all([
    listPayables(db, { view: "due", status: "open" }, 1, { today, pageSize: 100_000 }),
    listManualOpenTrades(db, "payable", { limit: 100_000 }),
    loadExpenseOverview(db, { paymentsLimit: 1 }),
  ]);
  const payableRows = await Promise.all(
    payables.rows
      .filter((row) => has(`payable:${row.documentId}`))
      .map(async (row) => {
        const dueOn = row.dueDate ?? row.invoiceDate;
        const fee = await payableFeePreview(
          db,
          row.registration.id,
          row.amount,
          row.remaining,
          dueOn,
        );
        return {
          ref: `payable:${row.documentId}`,
          label: row.partnerName,
          title: row.title,
          registrationId: row.registration.id,
          gross: row.remaining,
          dueOn,
          amount: fee?.net ?? row.remaining,
          withholding: fee?.withheld ?? 0n,
          recipient: await partnerAccount(db, row.partnerId),
          problem: fee?.kind === "unknown" ? "源泉徴収を確かめる" : null,
          settingsHref:
            fee?.kind === "unknown"
              ? `/payables/${row.documentId}#fee-withholding`
              : `/settings/partners/${row.partnerId ?? ""}#partner-payment`,
        };
      }),
  );
  const manualRows = await Promise.all(
    manual
      .filter((row) => has(`manual:${row.id}`))
      .map(async (row) => ({
        ref: `manual:${row.id}`,
        label: row.journalEntryId
          ? row.partner.name
          : `${row.partner.name} ${tradeOrigin(row).title}`,
        dueOn: fromDbDate(row.dueDate),
        amount: row.balance,
        recipient: await partnerAccount(db, row.partnerId),
        problem: null,
        settingsHref: `/settings/partners/${row.partnerId}#partner-payment`,
      })),
  );
  const claimRows = (
    await Promise.all(
      expense.unpaid.groups.map(async (group) => {
        const claims = group.claims.filter((row) => has(`claim:${row.id}`));
        if (!claims.length) return [];
        const claimant = await db.user.findUnique({
          where: { id: group.claimant.id },
          select: { employeeId: true },
        });
        const recipient = await employeeTransferAccount(db, claimant?.employeeId ?? null);
        return claims.map((row) => ({
          ref: `claim:${row.id}`,
          claimantId: group.claimant.id,
          label: group.claimant.displayName,
          dueOn: row.spentOn > today ? row.spentOn : today,
          amount: row.amount,
          recipient,
          problem: null,
          settingsHref: claimant?.employeeId
            ? employeeSettingsHref(claimant.employeeId)
            : "/settings/users",
        }));
      }),
    )
  ).flat();
  return [...payableRows, ...manualRows, ...claimRows];
}

function issue(row: TransferCandidate) {
  return (
    row.problem ?? (row.amount <= 0n ? "振込額を確かめる" : row.recipient ? null : "振込先を登録")
  );
}

export function transferGroups(
  rows: TransferCandidate[],
  kind: ZenginTransferKind,
  combine: boolean,
) {
  const groups = new Map<string, TransferCandidate[]>();
  for (const row of rows) {
    const account = row.recipient;
    const key = row.claimantId
      ? `claim:${row.claimantId}`
      : kind === "general" && combine && account
        ? JSON.stringify([
            account.bankCode,
            account.branchCode,
            account.accountType,
            account.accountNumber,
            account.holderKana,
          ])
        : row.ref;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export async function loadTransferOptions(
  db: Db,
  kind: ZenginTransferKind,
  runId?: string,
  refs?: readonly string[],
  options: { payrollDetail?: boolean } = {},
) {
  requireTransferAccess(kind, options);
  const [rows, wallets, latest] = await Promise.all([
    collectTransferCandidates(db, kind, runId, refs),
    db.wallet.findMany({
      where: { isActive: true, kind: "bank" },
      select: { id: true, name: true },
    }),
    db.transferBatch.findMany({
      where: { kind },
      orderBy: { createdAt: "desc" },
      distinct: ["walletId"],
      select: { walletId: true },
    }),
  ]);
  const batches = rows.length
    ? await db.transferBatch.findMany({
        where: { kind, sourceRefs: { hasSome: rows.map(({ ref }) => ref) } },
        orderBy: { createdAt: "desc" },
        select: { id: true, sourceRefs: true, transferDate: true },
      })
    : [];
  const previous = new Map<string, { id: string; date: CalendarDate }>();
  for (const batch of batches)
    for (const ref of batch.sourceRefs) {
      if (!previous.has(ref))
        previous.set(ref, { id: batch.id, date: fromDbDate(batch.transferDate) });
    }
  const destinations = new Map<string, string>();
  for (const group of transferGroups(rows, kind, true)) {
    for (const row of group) destinations.set(row.ref, group[0]!.ref);
  }
  return {
    rows: rows.map((row) => ({
      destination: destinations.get(row.ref)!,
      claimantId: row.claimantId,
      ref: row.ref,
      label: row.label,
      title: row.title,
      dueOn: row.dueOn,
      amount: row.amount,
      withholding: row.withholding ?? 0n,
      problem: issue(row),
      settingsHref:
        !options.payrollDetail && row.settingsHref.startsWith("/payroll") ? null : row.settingsHref,
      previous: previous.get(row.ref) ?? null,
    })),
    wallets: wallets.map((row) => ({
      ...row,
      hasSender: latest.some(({ walletId }) => walletId === row.id),
    })),
    walletId:
      latest.find(({ walletId }) => wallets.some(({ id }) => id === walletId))?.walletId ??
      (wallets.length === 1 ? wallets[0]!.id : ""),
  };
}

function payload(batch: { id: string; encrypted: string }) {
  return storedPayload.parse(
    JSON.parse(personalDataCipher().decrypt(batch.encrypted, transferTarget(batch.id))),
  );
}

/** A file that cannot be decrypted offers no match; the 要対応 screens load these files too. */
function readableTransfers(batch: { id: string; encrypted: string }) {
  try {
    return payload(batch).transfers ?? [];
  } catch {
    return [];
  }
}

export async function lockSources(tx: Tx, refs: ReadonlySet<string>) {
  const within = (prefix: string) =>
    [...refs].filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length));
  const payables = within("payable:");
  const manual = within("manual:");
  const claims = within("claim:");
  if (manual.length)
    await tx.$queryRaw`SELECT id FROM manual_open_trade WHERE id IN (${Prisma.join(manual)}) ORDER BY id FOR UPDATE`;
  if (payables.length)
    await tx.$queryRaw`SELECT id FROM document WHERE id IN (${Prisma.join(payables)}) ORDER BY id FOR UPDATE`;
  if (claims.length)
    await tx.$queryRaw`SELECT id FROM expense_claim WHERE id IN (${Prisma.join(claims)}) ORDER BY id FOR UPDATE`;
}

function requireTransferAccess(kind: string, options: { payrollDetail?: boolean }) {
  if (kind !== "general" && !options.payrollDetail)
    throw new SettingsError("給与を扱う権限がありません。管理者に確認してください");
}

export async function createTransferBatch(
  db: Db,
  input: TransferBatchInput,
  actor: string,
  options: { payrollDetail?: boolean } = {},
) {
  requireTransferAccess(input.kind, options);
  const data = batchInput.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "transferBatches");
    const existing = await tx.transferBatch.findUnique({
      where: { requestKey: data.requestKey },
      select: { id: true, createdBy: true, kind: true },
    });
    if (existing) requireTransferAccess(existing.kind, options);
    if (existing?.createdBy === actor) return existing.id;
    if (existing) throw new SettingsError("画面を読み込み直してください");
    const wallet = await tx.wallet.findUnique({
      where: { id: data.walletId },
      select: { kind: true, isActive: true },
    });
    if (!wallet?.isActive || wallet.kind !== "bank")
      throw new SettingsError("振込元の銀行口座を選んでください");
    const refs = new Set(data.refs);
    await lockSources(tx, refs);
    const rows = await collectTransferCandidates(tx, data.kind, data.runId, [...refs]);
    if (rows.length !== refs.size)
      throw new SettingsError("支払の状態が変わりました。選び直してください");
    const repeated = await tx.transferBatch.findMany({
      where: { kind: data.kind, sourceRefs: { hasSome: [...refs] } },
      select: { sourceRefs: true },
    });
    const repeatedCount = new Set(
      repeated.flatMap(({ sourceRefs }) => sourceRefs.filter((ref) => refs.has(ref))),
    ).size;
    if (repeatedCount && !data.repeat)
      throw new SettingsError(`${repeatedCount} 件は作成済みです。再作成を確認してください`, {
        field: "repeat",
      });
    const amount = rows.reduce((sum, row) => sum + row.amount, 0n);
    if (amount !== data.expectedTotal)
      throw new SettingsError("支払額が変わりました。選び直してください");
    for (const row of rows) {
      if (issue(row) || !row.recipient)
        throw new SettingsError(`${row.label} の振込先・振込額を確かめてください`);
    }
    const groups = transferGroups(rows, data.kind, data.combine);
    if (data.expectedCount !== undefined && groups.length !== data.expectedCount)
      throw new SettingsError("振込先が変わりました。選び直してください");
    const transfers = groups.map((group) => ({
      recipient: group[0]!.recipient!,
      amount: group.reduce((sum, row) => sum + row.amount, 0n),
    }));
    const last = data.sender
      ? null
      : await tx.transferBatch.findFirst({
          where: { walletId: data.walletId, kind: data.kind },
          orderBy: { createdAt: "desc" },
          select: { id: true, encrypted: true },
        });
    const sender: ZenginSender | undefined =
      data.sender ?? (last ? payload(last).sender : undefined);
    if (!sender) throw new SettingsError("振込元の口座と委託者コードを入力してください");
    let file: Buffer;
    try {
      file = writeZenginTransfer({
        kind: data.kind,
        transferDate: data.transferDate,
        sender: withZenginBankNames(sender),
        transfers: transfers.map(({ recipient, amount }) => ({
          recipient: withZenginBankNames(recipient),
          amount,
        })),
      });
    } catch (error) {
      if (error instanceof RangeError) throw new SettingsError(error.message);
      throw error;
    }
    const id = newId();
    const encrypted = personalDataCipher().encrypt(
      JSON.stringify({
        file: file.toString("base64"),
        sender,
        transfers: groups.map((group) =>
          group.map((row) => ({
            ref: row.ref,
            amount: String(row.amount),
            label: row.title ? `${row.label} · ${row.title}` : row.label,
            registrationId: row.registrationId,
            gross: row.gross?.toString(),
          })),
        ),
      }),
      transferTarget(id),
    );
    await tx.transferBatch.create({
      data: {
        id,
        requestKey: data.requestKey,
        kind: data.kind,
        walletId: data.walletId,
        transferDate: toDbDate(data.transferDate),
        sourceRefs: [...refs],
        count: transfers.length,
        total: amount,
        encrypted,
        createdBy: actor,
      },
    });
    await appendAuditLog(tx, {
      actor,
      action: "transfer_batch.create",
      entity: "transfer_batch",
      entityId: id,
      after: {
        kind: data.kind,
        walletId: data.walletId,
        transferDate: data.transferDate,
        sourceRefs: [...refs],
        count: transfers.length,
        amount,
      },
    });
    return id;
  });
}

export async function downloadTransferBatch(
  db: Db,
  id: string,
  actor: string,
  options: { payrollDetail?: boolean } = {},
) {
  return runInTransaction(db, async (tx) => {
    const batch = await tx.transferBatch.findUnique({ where: { id } });
    if (!batch) return null;
    requireTransferAccess(batch.kind, options);
    const prefix =
      batch.kind === "payroll" ? "kyuyo" : batch.kind === "bonus" ? "shoyo" : "furikomi";
    const fileName = `${prefix}-${fromDbDate(batch.transferDate).replaceAll("-", "")}-${batch.count}.txt`;
    const bytes = Buffer.from(payload(batch).file, "base64");
    await appendAuditLog(tx, {
      actor,
      action: "transfer_batch.download",
      entity: "transfer_batch",
      entityId: id,
      after: { kind: batch.kind, count: batch.count, transferDate: fromDbDate(batch.transferDate) },
    });
    return { bytes, fileName };
  });
}

export async function groupedTransfers(db: Db, walletIds: string[]) {
  const result = new Map<
    string,
    { id: string; amount: bigint; parts: z.infer<typeof transferPart>[] }[]
  >();
  for (const walletId of new Set(walletIds)) {
    const batches = await db.transferBatch.findMany({
      where: { kind: "general", walletId, count: { gt: 0 } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 30,
      select: { id: true, encrypted: true, sourceRefs: true },
    });
    const seen = new Set<string>();
    const choices = [];
    for (const batch of batches) {
      if (batch.sourceRefs.length > 1 && batch.sourceRefs.some((ref) => !seen.has(ref))) {
        const groups = readableTransfers(batch);
        for (const [index, parts] of groups.entries()) {
          if (
            parts.length < 2 ||
            parts.some(
              (part) =>
                seen.has(part.ref) ||
                !batch.sourceRefs.includes(part.ref) ||
                !/^(payable|manual):/.test(part.ref),
            )
          )
            continue;
          choices.push({
            id: `${batch.id}:${index}`,
            amount: parts.reduce((sum, part) => sum + BigInt(part.amount), 0n),
            parts,
          });
        }
      }
      for (const ref of batch.sourceRefs) seen.add(ref);
    }
    result.set(walletId, choices);
  }
  return result;
}
