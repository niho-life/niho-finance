import { headerKey } from "../csv/cells";
import type { TaxCategoryCode } from "@niho-finance/ledger";

export interface SourceAccount {
  account: string;
  subAccount?: string | null;
}
export interface AccountMapping extends SourceAccount {
  accountId: string;
  subAccountId?: string | null;
  partnerId?: string | null;
}
export interface JournalMapping {
  accounts: readonly AccountMapping[];
  partners?: ReadonlyMap<string, string>;
  departments?: ReadonlyMap<string, string>;
  taxes?: ReadonlyMap<string, TaxCategoryCode>;
}

export const accountKey = ({ account, subAccount }: SourceAccount) =>
  JSON.stringify([account, subAccount ?? null]);

/** Accounts that hold nothing: they stand for 「several accounts」 on the other side of a row. */
export const SUSPENSE_ACCOUNTS: readonly string[] = ["諸口", "複合"];

const aliases = [
  ["給料手当", "給与手当", "給料", "給与"],
  ["交際費", "接待交際費"],
  ["水道光熱費", "水道光熱", "光熱水費"],
  ["支払報酬料", "支払報酬"],
  ["工具器具備品", "工具器具及び備品", "工具器具および備品"],
  ["繰越利益剰余金", "繰越利益"],
  ["売上高", "売上"],
  ["仮払消費税", "仮払消費税等"],
  ["仮受消費税", "仮受消費税等"],
  ["前払金", "前渡金"],
  ["敷金・保証金", "敷金", "差入保証金", "保証金"],
  ["法人税、住民税及び事業税", "法人税・住民税及び事業税", "法人税等"],
];

interface Named {
  id: string;
  name: string;
  isActive?: boolean;
}
function unique<T extends Named>(items: T[], names: string[]) {
  const matches = items.filter(
    (item) => item.isActive !== false && names.includes(headerKey(item.name)),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function suggestAccountMapping(
  sourceNames: readonly SourceAccount[],
  accounts: readonly Named[],
  subAccounts: readonly (Named & { accountId: string; partnerId?: string | null })[],
): AccountMapping[] {
  const suggestions: AccountMapping[] = [];
  for (const source of sourceNames) {
    const key = headerKey(source.account);
    const exact = accounts.filter((a) => headerKey(a.name) === key);
    const group = aliases.find((names) => names.includes(key));
    const account = exact.length ? unique(exact, [key]) : group && unique([...accounts], group);
    if (!account) continue;
    const sub = source.subAccount
      ? unique(
          subAccounts.filter((s) => s.accountId === account.id),
          [headerKey(source.subAccount)],
        )
      : undefined;
    if (source.subAccount && !sub) continue;
    suggestions.push({
      ...source,
      accountId: account.id,
      subAccountId: sub?.id ?? null,
      partnerId: sub?.partnerId ?? null,
    });
  }
  return suggestions;
}
