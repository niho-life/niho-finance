import { carriedTradeCutoff } from "./carried-trades";
import { tradeOrigin } from "./trade-origin";
import { statementNamesPartner, type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { SettingsError } from "./errors";
import { payExpenseClaims } from "./expenses";
import type { ActorOptions } from "./journal";
import { listManualOpenTrades, postManualTradeSettlementInTransaction } from "./manual-trades";
import { listOpenPaymentMatches, payPayable } from "./payables";
import { payableFeePreview } from "./payable-withholding";
import { settleWalletTransactionWithEntry } from "./statements";
import { todayInJapan } from "./dates";
import {
  listPayrollSchedule,
  loadPayrollPayoutCandidates,
  payPayrollFromStatement,
  payPayrollTaxFromStatement,
} from "./payroll";
import { runInTransaction } from "./transaction";

export interface OutgoingMatch {
  kind: "payable" | "trade" | "expense" | "payroll" | "payroll_tax";
  id: string;
  claimIds?: string[];
  name: string;
  amount: bigint;
  sourceKind?: "monthly" | "bonus" | "year_end";
  employeeIds?: string[];
  restricted?: boolean;
}

export async function loadOutgoingMatches(
  db: Db,
  today: CalendarDate,
  options: { payrollDetail?: boolean; statementIds?: string[] } = {},
) {
  const [lines, payables, trades, claims, payroll, taxSchedule, cutoff] = await Promise.all([
    db.walletTransaction.findMany({
      where: {
        ...(options.statementIds ? { id: { in: options.statementIds } } : {}),
        cancelledAt: null,
        status: "pending",
        autoPosted: false,
        amount: { lt: 0n },
        wallet: { isActive: true },
      },
      select: {
        id: true,
        txnDate: true,
        amount: true,
        descriptionRaw: true,
        counterpartyRaw: true,
        walletId: true,
      },
    }),
    listOpenPaymentMatches(db, today),
    listManualOpenTrades(db, "payable"),
    db.expenseClaim.findMany({
      where: { status: "submitted", journalEntry: { status: "posted" } },
      select: {
        id: true,
        claimantId: true,
        amount: true,
        spentOn: true,
        claimant: { select: { name: true } },
      },
    }),
    loadPayrollPayoutCandidates(db),
    listPayrollSchedule(db),
    carriedTradeCutoff(db),
  ]);
  const matches = await Promise.all(
    lines.map(async (line) => {
      const amount = -line.amount;
      const date = fromDbDate(line.txnDate);
      const payrollReference = /給与|賞与/.test(
        `${line.descriptionRaw} ${line.counterpartyRaw ?? ""}`,
      );
      const named = (name: string, kana: string | null = null) =>
        statementNamesPartner(line, { name, nameKana: kana });
      const payableChoices = await Promise.all(
        payables
          .filter((row) => row.invoiceDate <= date && named(row.partnerName, row.partnerKana))
          .map(async (row) => {
            const withholding = await payableFeePreview(
              db,
              row.registrationEntryId,
              row.gross,
              row.remaining,
              date,
            );
            return row.remaining - (withholding?.withheld ?? 0n) === amount
              ? { kind: "payable" as const, id: row.id, name: row.name, amount }
              : null;
          }),
      );
      const choices: OutgoingMatch[] = [
        ...payroll
          .filter(
            (row) =>
              row.amount === amount &&
              row.paymentDate <= date &&
              (!row.directWalletId || row.directWalletId === line.walletId) &&
              (payrollReference || named(row.name.split(" · ").at(-1) ?? row.name)),
          )
          .map((row) => ({
            kind: "payroll" as const,
            id: row.sourceId,
            sourceKind: row.sourceKind,
            employeeIds: row.employeeIds,
            name: row.name,
            amount,
          })),
        ...payableChoices.filter((row): row is NonNullable<typeof row> => row !== null),
        ...taxSchedule
          .filter((row) => {
            const sourceMonths = [...row.payMonths, ...row.bonusMonths, ...row.yearEndMonths];
            return (
              !row.completedAt &&
              row.amount > 0n &&
              row.amount === amount &&
              sourceMonths.length > 0 &&
              sourceMonths.every((month) => month <= date.slice(0, 7))
            );
          })
          .map((row) => ({
            kind: "payroll_tax" as const,
            id: row.id,
            name: `${row.categoryLabel} · ${row.title}`,
            amount,
          })),
        ...trades
          .filter(
            (row) =>
              tradeOrigin(row).active &&
              (row.journalEntryId || date > cutoff.date) &&
              tradeOrigin(row).date <= date &&
              row.balance === amount &&
              named(row.partner.name),
          )
          .map((row) => ({
            kind: "trade" as const,
            id: row.id,
            name: tradeOrigin(row).title,
            amount,
          })),
      ];
      const groups = new Map<string, typeof claims>();
      for (const claim of claims) {
        const group = groups.get(claim.claimantId) ?? [];
        group.push(claim);
        groups.set(claim.claimantId, group);
      }
      for (const [claimantId, group] of groups) {
        if (
          !group.every((claim) => fromDbDate(claim.spentOn) <= date) ||
          group.reduce((sum, claim) => sum + claim.amount, 0n) !== amount ||
          !named(group[0]?.claimant.name ?? "")
        )
          continue;
        choices.push({
          kind: "expense",
          id: claimantId,
          claimIds: group.map((claim) => claim.id),
          name: `${group[0]?.claimant.name ?? ""} の立替精算`,
          amount,
        });
      }
      if (
        !options.payrollDetail &&
        choices.some((item) => item.kind === "payroll" || item.kind === "payroll_tax")
      ) {
        const other = choices.filter(
          (item) => item.kind !== "payroll" && item.kind !== "payroll_tax",
        );
        choices.splice(0, choices.length, ...other, {
          kind: "payroll",
          id: "",
          name: "給与の支払",
          amount,
          restricted: true,
        });
      }
      return choices.length ? ([line.id, choices] as const) : null;
    }),
  );
  return new Map(matches.filter((row): row is NonNullable<typeof row> => row !== null));
}

export async function applyOutgoingMatch(
  db: Db,
  statementId: string,
  selection: {
    kind: string;
    id: string;
    sourceKind?: "monthly" | "bonus" | "year_end";
    employeeIds?: string[];
  },
  options: ActorOptions & { payrollDetail?: boolean },
) {
  if ((selection.kind === "payroll" || selection.kind === "payroll_tax") && !options.payrollDetail)
    throw new SettingsError("給与を扱う権限がありません。管理者に確認してください");
  const matches = await loadOutgoingMatches(db, todayInJapan(), options);
  const candidates = (matches.get(statementId) ?? []).filter(
    (row) => row.kind === selection.kind && row.id === selection.id,
  );
  const choice =
    selection.kind === "payroll"
      ? candidates.find((row) => {
          const selectedEmployees = [...(selection.employeeIds ?? [])].sort();
          const candidateEmployees = [...(row.employeeIds ?? [])].sort();
          return (
            !!selection.sourceKind &&
            row.sourceKind === selection.sourceKind &&
            selectedEmployees.length > 0 &&
            selectedEmployees.length === candidateEmployees.length &&
            selectedEmployees.every((employeeId, index) => employeeId === candidateEmployees[index])
          );
        })
      : candidates.length === 1
        ? candidates[0]
        : undefined;
  if (!choice) throw new SettingsError("照合の候補が変わりました。明細を確認してください");
  const line = await db.walletTransaction.findUnique({
    where: { cancelledAt: null, id: statementId },
  });
  if (!line || line.status !== "pending" || line.amount !== -choice.amount) {
    throw new SettingsError("明細が変わりました。画面を読み込み直してください");
  }
  const paidOn = fromDbDate(line.txnDate);
  if (choice.kind === "payable") {
    await payPayable(
      db,
      choice.id,
      {
        paidOn,
        walletId: line.walletId,
        amount: choice.amount.toString(),
        walletTransactionId: statementId,
      },
      options,
    );
  } else if (choice.kind === "payroll") {
    await payPayrollFromStatement(
      db,
      {
        statementId,
        sourceKind: choice.sourceKind!,
        sourceId: choice.id,
        employeeIds: choice.employeeIds ?? [],
      },
      options,
    );
  } else if (choice.kind === "payroll_tax") {
    await payPayrollTaxFromStatement(db, { statementId, calendarItemId: choice.id }, options);
  } else if (choice.kind === "expense") {
    await payExpenseClaims(
      db,
      {
        claimantId: choice.id,
        claimIds: choice.claimIds ?? [],
        paidOn,
        walletId: line.walletId,
        walletTransactionId: statementId,
      },
      options,
    );
  } else {
    await runInTransaction(db, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${statementId} FOR UPDATE`;
      const current = await tx.walletTransaction.findUnique({
        where: { cancelledAt: null, id: statementId },
      });
      if (!current || current.status !== "pending" || current.amount !== -choice.amount)
        throw new SettingsError("明細は処理済みです");
      const posted = await postManualTradeSettlementInTransaction(
        tx,
        {
          tradeId: choice.id,
          walletId: line.walletId,
          paidOn,
          amount: choice.amount,
          statementLineId: statementId,
        },
        options,
      );
      await settleWalletTransactionWithEntry(tx, statementId, posted.journalEntryId, options);
    });
  }
}
