import {
  carriedRevisedBase,
  displayDate,
  formatYen,
  isCalendarDate,
  parseYenInput,
  previewCarriedDepreciation,
  type CalendarDate,
  type DepreciationMethod,
  type Money,
} from "@niho-finance/ledger";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";

export interface CarryDraft {
  carriedAccumulated: string;
  carriedRevisedBase: string;
  monthsBefore: string;
  annualAmount: string;
}

export function carryPreview(
  before: CalendarDate | null,
  date: string,
  method: DepreciationMethod | "",
  cost: Money | null,
  life: string,
  annual: string,
  accumulated: string,
) {
  if (!before || !isCalendarDate(date) || date >= before || !method || !cost) return null;
  const usefulLifeYears = Number(life);
  if (
    (method === "straight_line" || method === "declining_balance") &&
    (!Number.isInteger(usefulLifeYears) || usefulLifeYears < 2 || usefulLifeYears > 50)
  )
    return null;
  const annualAmount = parseYenInput(annual);
  if (method === "manual_annual" && annualAmount === null) return null;
  const asset = { acquisitionDate: date, cost, method, usefulLifeYears, annualAmount };
  const entered = parseYenInput(accumulated);
  return {
    ...previewCarriedDepreciation(asset, before),
    revised: entered !== null && entered < cost ? carriedRevisedBase(asset, before, entered) : null,
  };
}

export function CarriedFields({
  id,
  before,
  method,
  draft,
  preview,
  change,
  error,
  locked = false,
  annualLocked = false,
}: {
  id: string;
  before: CalendarDate | null;
  method: DepreciationMethod | "";
  draft: CarryDraft;
  preview: ReturnType<typeof carryPreview>;
  change: (patch: Partial<CarryDraft>) => void;
  error: (field: keyof CarryDraft) => string | undefined;
  locked?: boolean;
  annualLocked?: boolean;
}) {
  const accumulated = parseYenInput(draft.carriedAccumulated);
  const difference = preview && accumulated !== null ? accumulated - preview.accumulated : null;
  return (
    <>
      {before && (
        <>
          <FormField
            label="期首の償却累計額"
            htmlFor={id + "-accumulated"}
            required
            error={error("carriedAccumulated")}
            help={
              <>
                {displayDate(before)} より前の償却の合計
                {preview && difference !== null && difference !== 0n && (
                  <span className="block">
                    計算では {formatYen(preview.accumulated)} 円です（差額 {formatYen(difference)}{" "}
                    円）
                  </span>
                )}
              </>
            }
          >
            <MoneyInput
              id={id + "-accumulated"}
              value={draft.carriedAccumulated}
              disabled={locked}
              onValueChange={(carriedAccumulated) => change({ carriedAccumulated })}
            />
          </FormField>
          {method === "declining_balance" && (
            <FormField
              label="改定取得価額"
              htmlFor={id + "-revised"}
              help={
                <>
                  改定償却率に切り替わった期の期首の簿価
                  {!draft.carriedRevisedBase && preview?.revised?.base && (
                    <span className="block">
                      空欄なら {formatYen(preview.revised.base)} 円で計算します
                    </span>
                  )}
                  {!draft.carriedRevisedBase && preview?.revised?.unclear && (
                    <span className="block">
                      以前の台帳の額を入力してください。まだ切り替わっていないときは期首の簿価です
                    </span>
                  )}
                </>
              }
              error={error("carriedRevisedBase")}
            >
              <MoneyInput
                id={id + "-revised"}
                value={draft.carriedRevisedBase}
                disabled={locked}
                onValueChange={(carriedRevisedBase) => change({ carriedRevisedBase })}
              />
            </FormField>
          )}
          {method === "lump_sum_3y" && (
            <FormField
              label="経過月数"
              htmlFor={id + "-months"}
              error={error("monthsBefore")}
              help={
                <>
                  供用した期の開始日から最初の期の開始日まで
                  {!draft.monthsBefore && preview && (
                    <span className="block">空欄なら {preview.monthsBefore} か月で計算します</span>
                  )}
                </>
              }
            >
              <Input
                id={id + "-months"}
                type="number"
                min={0}
                step={1}
                value={draft.monthsBefore}
                disabled={locked}
                onChange={(event) => change({ monthsBefore: event.currentTarget.value })}
              />
            </FormField>
          )}
        </>
      )}
      {method === "manual_annual" && (
        <FormField label="年額" required htmlFor={id + "-annual"} error={error("annualAmount")}>
          <MoneyInput
            id={id + "-annual"}
            value={draft.annualAmount}
            disabled={annualLocked}
            onValueChange={(annualAmount) => change({ annualAmount })}
          />
        </FormField>
      )}
    </>
  );
}
