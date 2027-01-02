"use client";

import { useTransition, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatAmountDisplay } from "@/lib/format";
import { freezeBudgetAction, previewBudgetAction } from "../cashflow/budget-actions";

export function FreezeBudget({
  current,
  years,
  customers,
}: {
  current: number;
  years: number[];
  customers: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [prospects, setProspects] = useState(false);
  const [year, setYear] = useState(current);
  const [preview, setPreview] = useState<{
    signature: string;
    sales: string;
    expense: string;
    profit: string;
  }>();
  const [error, setError] = useState<string>();
  const [pending, transition] = useTransition();
  const toast = useToast();
  const close = () => {
    setPreview(undefined);
    setError(undefined);
    setProspects(false);
    setOpen(false);
  };
  const submit = () =>
    transition(async () => {
      setError(undefined);
      if (!preview) {
        const result = await previewBudgetAction(year, prospects);
        if (result.ok) setPreview(result.data);
        else setError(result.error);
        return;
      }
      const result = await freezeBudgetAction(year, preview.signature, prospects);
      if (!result.ok) {
        setError(result.error);
        setPreview(undefined);
        return;
      }
      close();
      toast(`第 ${year} 期の予算を固めました`);
    });
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        予算として固める
      </Button>
      {open ? (
        <Sheet open title="予算として固める" onClose={close}>
          <div className="grid gap-4">
            <label className="grid gap-1 text-sm">
              会計期間
              <Select
                disabled={pending}
                value={year}
                onChange={(event) => {
                  setYear(Number(event.currentTarget.value));
                  setPreview(undefined);
                }}
              >
                {years.map((value) => (
                  <option key={value} value={value}>
                    第 {value} 期
                  </option>
                ))}
              </Select>
            </label>
            {customers ? (
              <label className="flex min-h-6 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={prospects}
                  disabled={pending}
                  onChange={(event) => {
                    setProspects(event.currentTarget.checked);
                    setPreview(undefined);
                  }}
                />
                商談中の案件も入れる
              </label>
            ) : null}
            {preview ? (
              <dl className="grid gap-2 border-y border-border py-2">
                {[
                  ["売上高", preview.sales],
                  ["費用", preview.expense],
                  ["利益", preview.profit],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between text-sm">
                    <dt>{label}</dt>
                    <dd>{formatAmountDisplay(BigInt(value ?? "0"))} 円</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            ) : null}
            <Button type="button" disabled={pending} onClick={submit}>
              {preview ? "第 " + year + " 期の予算を固める" : "内容を確かめる"}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
