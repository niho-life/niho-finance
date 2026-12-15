import type { EntryFormOptions } from "@niho-finance/db";
import { EXPENSE_ASSET_REASONS, type CalendarDate, type Money } from "@niho-finance/ledger";
import { formatYenDisplay } from "@/lib/format";

export type AssetDecisionKind = "special" | "life" | "lump" | "keep";

export interface AssetDraft {
  kind?: AssetDecisionKind;
  companyEligible?: boolean;
  accountId?: string;
  name?: string;
  inServiceDate?: string;
  life?: string;
  reason?: keyof typeof EXPENSE_ASSET_REASONS;
  other?: string;
}

export function ExpenseAssetFields({
  draft,
  update,
  kind,
  accounts,
  accountId,
  name,
  date,
  inServiceDate,
  life,
  specialProblem,
  limit,
  lump,
  supplies,
}: {
  draft: AssetDraft;
  update: (patch: Partial<AssetDraft>) => void;
  kind: AssetDecisionKind;
  accounts: readonly EntryFormOptions["accounts"][number][];
  accountId: string;
  name: string;
  date: CalendarDate;
  inServiceDate: string;
  life: string;
  specialProblem: string | null;
  limit: { cap: Money; remaining: Money } | undefined;
  lump: boolean;
  supplies: boolean;
}) {
  return (
    <fieldset className="min-w-0 rounded-card border border-border p-3 md:col-span-2">
      <legend className="px-1 text-sm font-bold">
        {supplies ? "固定資産の候補です" : "固定資産の登録"}
      </legend>
      {supplies ? (
        <p className="mb-2 text-[13px] text-muted">
          1 つ 10 万円以上で 1 年以上使う物は、台帳に載せて償却します。
        </p>
      ) : null}
      {specialProblem ? (
        <p className="mb-2 text-[13px] text-muted">{specialProblem}</p>
      ) : (
        <label className="mb-2 flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={draft.companyEligible ?? false}
            onChange={(event) =>
              update({ companyEligible: event.currentTarget.checked, kind: undefined })
            }
          />
          青色申告など、特例の適用要件を満たしている
        </label>
      )}
      {[
        !specialProblem && draft.companyEligible
          ? (["special", "今期に全額を償却する（特例）"] as const)
          : null,
        ["life", "耐用年数で償却する"] as const,
        lump ? (["lump", "3 年で均等に償却する（一括償却）"] as const) : null,
        supplies ? (["keep", "消耗品のまま記録する"] as const) : null,
      ].map(
        (option) =>
          option && (
            <div key={option[0]}>
              <label className="flex min-h-8 items-center gap-2 text-[14px] font-semibold">
                <input
                  type="radio"
                  name="asset-kind"
                  checked={kind === option[0]}
                  onChange={() => update({ kind: option[0] })}
                />
                {option[1]}
              </label>
              {kind === "special" && option[0] === "special" && limit ? (
                <p className="mb-1 pl-5 text-[13px] text-muted">
                  今期の残り {formatYenDisplay(limit.remaining)} 円（上限{" "}
                  {formatYenDisplay(limit.cap)} 円）
                </p>
              ) : null}
            </div>
          ),
      )}
      {kind === "keep" ? (
        <div className="mt-2 grid gap-2">
          <label className="flex min-w-0 flex-col gap-1 text-[13px] font-bold">
            消耗品のままにする理由
            <select
              className="control min-w-0"
              value={draft.reason ?? ""}
              onChange={(event) => {
                const reason = event.currentTarget.value;
                update({
                  reason:
                    reason === "bulk" || reason === "repair" || reason === "other"
                      ? reason
                      : undefined,
                });
              }}
            >
              <option value="">選んでください</option>
              {Object.entries(EXPENSE_ASSET_REASONS).map(([reason, label]) => (
                <option key={reason} value={reason}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {draft.reason === "other" ? (
            <textarea
              className="control"
              aria-label="その他の理由"
              value={draft.other ?? ""}
              maxLength={200}
              onChange={(event) => update({ other: event.currentTarget.value })}
            />
          ) : null}
        </div>
      ) : (
        <div className="mt-2 grid gap-2 md:grid-cols-3">
          {supplies ? (
            <label className="flex min-w-0 flex-col gap-1 text-[13px] font-bold md:col-span-3">
              固定資産の科目
              <select
                className="control"
                value={accountId}
                onChange={(event) =>
                  update({ accountId: event.currentTarget.value, life: undefined })
                }
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="flex min-w-0 flex-col gap-1 text-[13px] font-bold">
            資産の名称
            <input
              className="control"
              value={name}
              maxLength={100}
              onChange={(event) => update({ name: event.currentTarget.value })}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-[13px] font-bold">
            使い始めた日
            <input
              type="date"
              className="control"
              min={date}
              value={inServiceDate}
              onChange={(event) => update({ inServiceDate: event.currentTarget.value })}
            />
          </label>
          {kind === "life" ? (
            <label className="flex min-w-0 flex-col gap-1 text-[13px] font-bold">
              耐用年数（年）
              <input
                type="number"
                className="control"
                min={2}
                max={50}
                step={1}
                value={life}
                onChange={(event) => update({ life: event.currentTarget.value })}
              />
            </label>
          ) : null}
        </div>
      )}
    </fieldset>
  );
}
