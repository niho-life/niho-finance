"use client";

import type { PreBookTax } from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import { useState } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { savePreBookTaxAction } from "../../actions";

function Period({
  prefix,
  period,
}: {
  prefix: string;
  period?: { startDate: string; endDate: string };
}) {
  return (
    <>
      <FormField label="開始日" htmlFor={prefix + "Start"}>
        <Input
          type="date"
          name={prefix + "Start"}
          id={prefix + "Start"}
          defaultValue={period?.startDate}
        />
      </FormField>
      <FormField label="終了日" htmlFor={prefix + "End"}>
        <Input
          type="date"
          name={prefix + "End"}
          id={prefix + "End"}
          defaultValue={period?.endDate}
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

export function PreBookForm({
  initial,
  firstNo,
  readOnly,
}: {
  initial: PreBookTax;
  firstNo: number;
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
        {[firstNo - 1, firstNo - 2]
          .filter((no) => no > 0)
          .map((no) => {
            const year = initial.years.find((value) => value.no === no);
            return (
              <section key={no} className="rounded-card border border-border bg-surface p-5">
                <h2 className="font-bold">第 {no} 期</h2>
                <input type="hidden" name="year" value={no} />
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  <Period prefix={String(no)} period={year} />
                  <Amount name={no + "Sales"} label="課税売上高（税抜・円）" value={year?.sales} />
                  <Amount
                    name={no + "SpecificSales"}
                    label="最初の 6 か月の課税売上高（税抜・円）"
                    value={year?.specificSales}
                  />
                  <Amount
                    name={no + "Payroll"}
                    label="最初の 6 か月の給与支払額（円・任意）"
                    value={year?.payroll}
                  />
                </div>
              </section>
            );
          })}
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
