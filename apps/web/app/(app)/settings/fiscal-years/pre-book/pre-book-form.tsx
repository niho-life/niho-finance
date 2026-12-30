"use client";

import type { PreBookTax } from "@niho-finance/db";
import {
  checkFiscalYearPeriod,
  formatYenInput,
  isCalendarDate,
  specificPeriodOf,
  type FiscalYearPeriod,
} from "@niho-finance/ledger";
import { useState } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formatPeriod } from "@/lib/format";
import { savePreBookTaxAction } from "../../actions";

function Period({
  prefix,
  period,
  onChange,
}: {
  prefix: string;
  period?: { startDate: string; endDate: string };
  onChange?: (change: { startDate?: string; endDate?: string }) => void;
}) {
  return (
    <>
      <FormField label="開始日" htmlFor={prefix + "Start"}>
        <Input
          type="date"
          name={prefix + "Start"}
          id={prefix + "Start"}
          defaultValue={period?.startDate}
          onChange={(event) => onChange?.({ startDate: event.currentTarget.value })}
        />
      </FormField>
      <FormField label="終了日" htmlFor={prefix + "End"}>
        <Input
          type="date"
          name={prefix + "End"}
          id={prefix + "End"}
          defaultValue={period?.endDate}
          onChange={(event) => onChange?.({ endDate: event.currentTarget.value })}
        />
      </FormField>
    </>
  );
}

function Amount({ name, label, value }: { name: string; label: string; value?: string | null }) {
  return (
    <FormField label={label} htmlFor={name}>
      <MoneyInput name={name} id={name} defaultValue={value ? formatYenInput(BigInt(value)) : ""} />
    </FormField>
  );
}

/** One year before the book: its sales, and those of the days its 特定期間 covers. */
function PreBookYear({
  proposal,
  year,
}: {
  proposal: { no: number } & FiscalYearPeriod;
  year?: PreBookTax["years"][number];
}) {
  const { no } = proposal;
  const [period, setPeriod] = useState<{ startDate: string; endDate: string }>(year ?? proposal);
  const { startDate, endDate } = period;
  const half =
    isCalendarDate(startDate) &&
    isCalendarDate(endDate) &&
    checkFiscalYearPeriod({ startDate, endDate }).ok
      ? specificPeriodOf({ startDate, endDate })
      : null;
  const halfLabel = half ? formatPeriod(half.startDate, half.endDate) : "最初の 6 か月";
  return (
    <section className="rounded-card border border-border bg-surface p-5">
      <h2 className="font-bold">第 {no} 期</h2>
      <input type="hidden" name="year" value={no} />
      <input
        type="hidden"
        name={no + "Proposed"}
        value={`${proposal.startDate}/${proposal.endDate}`}
      />
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <Period
          prefix={String(no)}
          period={period}
          onChange={(change) => setPeriod({ ...period, ...change })}
        />
        <Amount name={no + "Sales"} label="課税売上高（税抜・円）" value={year?.sales} />
        <Amount
          name={no + "SpecificSales"}
          label={`${halfLabel} の課税売上高（税抜・円）`}
          value={year?.specificSales}
        />
        <Amount
          name={no + "Payroll"}
          label={`${halfLabel} の給与支払額（円・任意）`}
          value={year?.payroll}
        />
      </div>
    </section>
  );
}

export function PreBookForm({
  initial,
  proposals,
  readOnly,
}: {
  initial: PreBookTax;
  proposals: ({ no: number } & FiscalYearPeriod)[];
  readOnly: boolean;
}) {
  const toast = useToast();
  const [losses, setLosses] = useState<{ key: number; loss?: PreBookTax["losses"][number] }[]>(() =>
    initial.losses.map((loss, index) => ({ key: index, loss })),
  );
  const [next, setNext] = useState(losses.length);
  const { onSubmit, pending, error } = useFormSubmit(savePreBookTaxAction, {
    reset: false,
    onSuccess: () => toast("導入前の期を保存しました"),
  });
  return (
    <form onSubmit={onSubmit} className="grid gap-5">
      <fieldset disabled={readOnly || pending} className="grid gap-5">
        {proposals.map((proposal) => (
          <PreBookYear
            key={proposal.no}
            proposal={proposal}
            year={initial.years.find((year) => year.no === proposal.no)}
          />
        ))}
        <section className="rounded-card border border-border bg-surface p-5">
          <h2 className="font-bold">青色申告の繰越欠損金</h2>
          {losses.map(({ key, loss }, index) => {
            const prefix = "loss" + key;
            return (
              <div key={key} className="mt-3 grid items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
                <input type="hidden" name="loss" value={prefix} />
                <Period prefix={prefix} period={loss} />
                <Amount name={prefix + "Amount"} label="控除未済額（円）" value={loss?.amount} />
                {!readOnly && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`欠損金の ${index + 1} 行目を外す`}
                    onClick={() => setLosses(losses.filter((row) => row.key !== key))}
                  >
                    外す
                  </Button>
                )}
              </div>
            );
          })}
          {!readOnly && losses.length < 10 && (
            <Button
              className="mt-3"
              type="button"
              variant="ghost"
              onClick={() => {
                setLosses([...losses, { key: next, loss: undefined }]);
                setNext(next + 1);
              }}
            >
              事業年度を追加
            </Button>
          )}
        </section>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error.error}
        </p>
      )}
      {!readOnly && (
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "保存中…" : "保存"}
          </Button>
        </div>
      )}
    </form>
  );
}
