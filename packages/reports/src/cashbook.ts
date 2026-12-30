import { normalSide, type Money } from "@niho-finance/ledger";
import { isIncomeAccount, partnerOfLine, NONE_KEY } from "./breakdown";
import { buildGeneralLedger, type GeneralLedgerTarget } from "./general-ledger";
import type { ReportPeriod } from "./period";
import { indexSource, withAdjustmentFilter, type ReportSource, type ReportWallet } from "./source";

export function cashbookWallets(source: ReportSource): ReportWallet[] {
  const cashAccounts = new Set(
    source.accounts.filter(({ isCashLike }) => isCashLike).map(({ id }) => id),
  );
  return source.wallets.filter(
    (wallet) =>
      ["bank", "cash", "stripe"].includes(wallet.kind) && cashAccounts.has(wallet.accountId),
  );
}

export function chooseCashbookWallet(source: ReportSource, id: string | null): ReportWallet | null {
  const wallets = cashbookWallets(source);
  return (
    wallets.find((wallet) => wallet.id === id) ??
    wallets.find((wallet) => wallet.isActive && wallet.kind === "bank") ??
    wallets.find((wallet) => wallet.isActive) ??
    wallets[0] ??
    null
  );
}

export function buildCashbook(source: ReportSource, period: ReportPeriod, wallet: ReportWallet) {
  const ledger = buildGeneralLedger(source, period, {
    accountId: wallet.accountId,
    subAccountId: wallet.subAccountId,
    includeLineNo: true,
  });
  const index = indexSource(source);
  const entries = new Map(source.entries.map((entry) => [entry.id, entry]));
  const rows = ledger.rows.map((row) => {
    const entry = entries.get(row.entryId);
    const line = entry?.lines.find(({ lineNo }) => lineNo === row.lineNo);
    const partnerId =
      entry && line ? partnerOfLine(entry, line, index, { fromOtherLines: true }) : null;
    const evidence = entry?.evidenceIds?.length
      ? "あり"
      : entry?.kind === "normal" &&
          entry.status === "posted" &&
          !["payroll", "fixed_asset", "year_end", "system"].includes(entry.sourceKind)
        ? "なし"
        : "不要";
    return {
      ...row,
      partnerName: partnerId ? (index.partnersById.get(partnerId)?.name ?? null) : null,
      evidence,
    };
  });
  return { ...ledger, wallet, rows };
}

export const SUBSIDIARY_AXES = ["partner", "tag", "segment"] as const;
export type SubsidiaryAxis = (typeof SUBSIDIARY_AXES)[number];
export const SUBSIDIARY_AXIS_LABELS: Record<SubsidiaryAxis, string> = {
  partner: "取引先",
  tag: "タグ",
  segment: "セグメント",
};

interface Group {
  key: string;
  name: string;
  opening: Money;
  debit: Money;
  credit: Money;
  closing: Money;
}

export function buildSubsidiaryLedger(
  source: ReportSource,
  period: ReportPeriod,
  target: GeneralLedgerTarget,
  axis: SubsidiaryAxis,
) {
  const index = indexSource(
    target.adjustments
      ? withAdjustmentFilter(source, period.fiscalYear, target.adjustments)
      : source,
  );
  const account = index.accountsById.get(target.accountId);
  if (!account) throw new Error("補助元帳の科目が見つかりません");
  const sign = normalSide(account.kind) === "debit" ? 1n : -1n;
  const fiscalReset = isIncomeAccount(account) || account.kind === "internal";
  const groups = new Map<string, Group>();
  for (const entry of index.entries) {
    if (entry.entryDate > period.to) break;
    if (fiscalReset && entry.entryDate < period.fiscalYear.startDate) continue;
    for (const line of entry.lines) {
      if (
        line.accountId !== account.id ||
        (target.subAccountId && line.subAccountId !== target.subAccountId) ||
        (period.segmentId && line.segmentId !== period.segmentId)
      )
        continue;
      const partner =
        axis === "partner"
          ? partnerOfLine(entry, line, index, { fromOtherLines: isIncomeAccount(account) })
          : null;
      const tags = axis === "tag" ? [...line.memoTagIds].sort() : [];
      const segment = axis === "segment" ? line.segmentId : null;
      const key = partner ?? segment ?? (tags.length ? tags.join(",") : NONE_KEY);
      const name = partner
        ? index.partnersById.get(partner)?.name
        : segment
          ? index.segmentsById.get(segment)?.name
          : tags.length
            ? tags
                .map((id) => index.memoTagsById.get(id)?.name ?? "")
                .filter(Boolean)
                .join("・")
            : `${SUBSIDIARY_AXIS_LABELS[axis]}なし`;
      const group = groups.get(key) ?? {
        key,
        name: name || `${SUBSIDIARY_AXIS_LABELS[axis]}なし`,
        opening: 0n,
        debit: 0n,
        credit: 0n,
        closing: 0n,
      };
      if (entry.entryDate < period.from || index.carriedOpeningIds.has(entry.id))
        group.opening += (line.side === "debit" ? line.amount : -line.amount) * sign;
      else if (line.side === "debit") group.debit += line.amount;
      else group.credit += line.amount;
      group.closing = group.opening + (group.debit - group.credit) * sign;
      groups.set(key, group);
    }
  }
  const rows = [...groups.values()].sort((a, b) => {
    if (a.key === NONE_KEY) return 1;
    if (b.key === NONE_KEY) return -1;
    return a.name.localeCompare(b.name, "ja");
  });
  return { account, axis, rows };
}
