import { createHash } from "node:crypto";
import { parseCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { buildLaborPaymentEntry, PAYROLL_SUB_ACCOUNTS } from "@niho-finance/payroll";
import { appendAuditLog, type Db } from "./audit";
import { toDbDate } from "./dates";
import { lockForReversal, replaceJournalEntry } from "./entries";
import { SettingsError } from "./errors";
import { stableJson } from "./stable-json";
import { postJournalEntryInTransaction } from "./journal";
import { RENEWAL_PREFIX } from "./labor-insurance";
import { laborPaymentSource, loadLaborRenewal, NOT_APPLICABLE } from "./labor-renewal";
import { assertPostable, loadLedgerRefs, toJournalEntry } from "./payroll";
import { lockSettings, runInTransaction } from "./transaction";

export type LaborPaymentInput = {
  year: number;
  version: number;
  period: number;
  date: CalendarDate;
  walletId: string;
  /**
   * Whether last year's estimate is in 法定福利費 (`true`) or in 前払費用. Asked when it was not
   * booked here; the entries here put it in 前払費用.
   */
  expensed?: boolean | undefined;
  /** Books what 預り金 lacks in 法定福利費. */
  coverShortage?: boolean;
  replaceId?: string;
  reason?: string;
};

async function plan(db: Db, input: LaborPaymentInput, lock: boolean) {
  const { year, version, period, replaceId } = input;
  const date = parseCalendarDate(input.date);
  const state = await loadLaborRenewal(db, year);
  const result = state.result;
  if (!state.applies) throw new SettingsError(NOT_APPLICABLE);
  if (!result || !version || state.version !== version || state.changed || state.ratesChanged)
    throw new SettingsError("最新の賃金で年度更新を保存してください");
  const payment = result.payments[period - 1];
  if (!payment || !Number.isInteger(period)) throw new SettingsError("納付の期を確認してください");
  const previous = state.posted.find((row) => row.period === period);
  if (previous && previous.id !== replaceId) throw new SettingsError("この期は登録済みです");
  if (replaceId && (!previous || !input.reason?.trim()))
    throw new SettingsError("訂正する仕訳と理由を確認してください");
  // The later payments use up what the first one booked: always from the same amounts.
  const before = state.posted.find((row) => row.period === period - 1);
  if (period > 1 && (!before || before.outdated))
    throw new SettingsError(
      before ? "前の期の納付の仕訳を訂正してください" : "前の期の納付を登録してください",
    );
  if (period === 1 && result.declared) {
    if (state.carried === "partial")
      throw new SettingsError(`${year - 1}年度の納付の仕訳を登録・訂正してください`);
    if (state.carried === "none" && input.expensed === undefined)
      throw new SettingsError("申告済概算保険料の計上科目を選んでください");
  }
  if (previous && previous.date > date)
    throw new SettingsError("訂正日は元の納付日以降にしてください");
  const sourceId = laborPaymentSource(year, period, version);
  const refs = await loadLedgerRefs(db, {
    date,
    lock,
    walletId: payment.amount ? input.walletId : null,
    dateField: "date",
    walletField: "walletId",
    additionalAccounts: ["1300", "1350", "1250"],
  });
  if (payment.amount && !refs.wallet) throw new SettingsError("支払元の口座を選んでください");
  const sub = PAYROLL_SUB_ACCOUNTS.employmentInsurance;
  const subId = refs.subAccounts.get(`${sub.accountCode}:${sub.name}`);
  const needed = period === 1 ? result.withheld : 0n;
  if (needed && !refs.accounts.get(sub.accountCode)?.isActive)
    throw new SettingsError("勘定科目「預り金」を確認してください");
  const balance =
    needed && subId
      ? (
          await db.journalLine.findMany({
            where: {
              subAccountId: subId,
              journalEntry: { entryDate: { lte: toDbDate(date) }, id: { not: replaceId } },
            },
            select: { amount: true, side: true },
          })
        ).reduce(
          (sum, row) => sum + (row.side === "debit" ? -row.amount : row.amount),
          -state.reserved.reduce(
            (sum, row) => sum + (row.paymentDate <= date ? row.withheld : 0n),
            0n,
          ),
        )
      : 0n;
  const available = balance > 0n ? balance : 0n;
  const shortage = needed > available ? needed - available : 0n;
  if (shortage && !input.coverShortage)
    return { shortage, available, preview: null, entry: null, token: "" };
  const draft = buildLaborPaymentEntry(result, period, {
    priorEmployee: state.priorEmployee,
    deposit: needed - shortage,
    expensed: state.carried === "none" && Boolean(input.expensed),
  });
  if (!draft.lines.length) throw new SettingsError("仕訳の対象額はありません");
  for (const line of draft.lines) {
    if (line.target.kind === "account" && !refs.accounts.get(line.target.accountCode)?.isActive) {
      throw new SettingsError(
        "設定 › 勘定科目 で法定福利費・前払費用・立替金・未収入金を確認してください",
      );
    }
  }
  const { entry, preview } = toJournalEntry(draft, refs, {
    date,
    sourceId,
    pendingSubAccounts: false,
  });
  assertPostable(entry, refs);
  const token = createHash("sha256")
    .update(stableJson({ input, entry, preview, available }))
    .digest("hex");
  return {
    shortage,
    available,
    preview,
    entry: { ...entry, fiscalYearId: refs.fiscalYear.id },
    token,
  };
}

export async function previewLaborPayment(db: Db, input: LaborPaymentInput) {
  const { shortage, available, preview, token } = await plan(db, input, false);
  return { shortage, available, preview, token };
}

export async function postLaborPayment(
  db: Db,
  input: LaborPaymentInput,
  token: string,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const target = input.replaceId
      ? await lockForReversal(tx, input.replaceId, input.date, "payroll")
      : null;
    const { entry, token: expected } = await plan(tx, input, true);
    if (!entry || expected !== token) throw new SettingsError("仕訳をもう一度確認してください");
    const post = () => postJournalEntryInTransaction(tx, entry, { actor });
    let recorded;
    if (input.replaceId && target) {
      recorded = (
        await replaceJournalEntry(
          tx,
          input.replaceId,
          target.date,
          input.reason!.trim(),
          { actor },
          post,
        )
      ).replacement;
    } else recorded = await post();
    const item = await tx.calendarItem.findFirst({
      where: {
        fiscalYearId: null,
        ruleKey: `${RENEWAL_PREFIX}${input.year}.${input.period}`,
      },
    });
    if (item && !item.completedAt) {
      const after = await tx.calendarItem.update({
        where: { id: item.id },
        data: { completedAt: new Date(), completedBy: actor },
      });
      await appendAuditLog(tx, {
        actor,
        entity: "calendar_item",
        entityId: item.id,
        action: "calendar_item.complete",
        before: item,
        after,
      });
    }
    await appendAuditLog(tx, {
      actor,
      entity: "labor_insurance_year",
      action: "labor_insurance_year.post",
      entityId: recorded.id,
      after: {
        year: input.year,
        version: input.version,
        period: input.period,
        entryId: recorded.id,
      },
    });
    return recorded.no;
  });
}
