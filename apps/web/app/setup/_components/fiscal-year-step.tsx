"use client";

import {
  ACCOUNTING_METHOD_LABELS,
  ACCOUNTING_METHODS,
  CONSUMPTION_TAX_METHOD_LABELS,
  CONSUMPTION_TAX_METHODS,
  defaultAccountingMethod,
  type AccountingMethod,
  type ConsumptionTaxMethod,
} from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { describedBy, FormField, Input } from "@/components/ui/form";
import type { ActionError } from "@/lib/action-types";
import { formatDate, formatPeriod } from "@/lib/format";
import { createFirstFiscalYearAction } from "../actions";

const CONSUMPTION_TAX_HELP: Record<ConsumptionTaxMethod, string> = {
  exempt: "インボイスに登録したら変えます",
  general: "課税事業者で、仕入の消費税を実額で差し引く",
  simplified: "課税事業者で、みなし仕入率で計算する（届出が必要）",
};

/** Step 2: choose the first fiscal year of the book. */
export function FiscalYearStep({
  startDate: foundedOn,
  proposedEndDate,
  proposal,
  fiscalYearEndMonth,
  hasRegistration,
}: {
  startDate: string;
  proposedEndDate: string;
  proposal: { no: number; startDate: string; endDate: string };
  fiscalYearEndMonth: number;
  hasRegistration: boolean;
}) {
  const id = useId();
  const [moving, setMoving] = useState(proposal.no > 1);
  const [no, setNo] = useState(String(Math.max(2, proposal.no)));
  const [carriedStart, setCarriedStart] = useState(proposal.no === 1 ? "" : proposal.startDate);
  const [carriedEnd, setCarriedEnd] = useState(proposal.endDate);
  const [foundingEnd, setFoundingEnd] = useState(proposedEndDate);
  const startDate = moving ? carriedStart : foundedOn;
  const endDate = moving ? carriedEnd : foundingEnd;
  const setEndDate = moving ? setCarriedEnd : setFoundingEnd;
  const [selected, setSelected] = useState<ConsumptionTaxMethod>();
  const consumptionTax = selected ?? (moving || hasRegistration ? undefined : "exempt");
  const [missingTax, setMissingTax] = useState(false);
  const [accountingMethod, setAccountingMethod] = useState<AccountingMethod>("tax_inclusive");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();

  const exempt = consumptionTax === "exempt";
  const method = exempt ? "tax_inclusive" : accountingMethod;
  const period = startDate && endDate ? formatPeriod(startDate, endDate) : "—";

  function create() {
    if (!consumptionTax) return;
    startTransition(async () => {
      const result = await createFirstFiscalYearAction({
        endDate,
        carryOver: moving ? { no: Number(no), startDate } : undefined,
        consumptionTax,
        accountingMethod: method,
      });
      if (result && !result.ok) setError(result);
    });
  }

  return (
    <div className="flex flex-col gap-5">
      <fieldset className="grid gap-2 md:grid-cols-2">
        <legend className="sr-only">帳簿の始め方</legend>
        {["設立した期から始める", "ほかの会計ソフトから移る"].map((label, i) => (
          <label
            key={label}
            className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3"
          >
            <input
              type="radio"
              name="startMode"
              checked={moving === (i === 1)}
              onChange={() => {
                setMoving(i === 1);
                setError(null);
              }}
              className="mt-1 accent-[var(--primary)]"
            />
            <span className="font-bold">
              {label}
              <span className="block text-xs font-normal text-muted">
                {i === 0
                  ? "設立日から第 1 期を始めます"
                  : "使い始める期と、期首の残高を引き継ぎます"}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {moving && (
        <p className="text-sm text-muted">旧ソフトで開いている期と同じ番号・期間にします</p>
      )}
      <dl className={moving ? "grid gap-4 md:grid-cols-3" : "grid gap-4 md:grid-cols-2"}>
        {moving ? (
          <>
            <FormField label="期の番号" htmlFor={id + "-no"}>
              <Input
                id={id + "-no"}
                type="number"
                min={2}
                max={200}
                value={no}
                onChange={(e) => setNo(e.currentTarget.value)}
              />
            </FormField>
            <FormField label="開始日" htmlFor={id + "-start"}>
              <Input
                id={id + "-start"}
                type="date"
                value={startDate}
                min={foundedOn}
                onChange={(e) => setCarriedStart(e.currentTarget.value)}
              />
            </FormField>
          </>
        ) : (
          <div>
            <dt className="text-[12px] font-bold text-muted">開始日（設立日）</dt>
            <dd className="num mt-1 text-[16px] font-bold">{formatDate(startDate)}</dd>
          </div>
        )}
        <FormField
          label="終了日"
          htmlFor={`${id}-end`}
          help={`決算月（${fiscalYearEndMonth} 月）の末日を提案しています`}
          error={error?.fieldErrors.endDate}
        >
          <Input
            id={`${id}-end`}
            type="date"
            value={endDate}
            min={startDate}
            onChange={(event) => setEndDate(event.currentTarget.value)}
            {...describedBy(`${id}-end`, { help: true, error: error?.fieldErrors.endDate })}
          />
        </FormField>
      </dl>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[12px] font-bold text-muted">消費税の区分</legend>
        {CONSUMPTION_TAX_METHODS.map((value) => (
          <label
            key={value}
            className={`flex cursor-pointer items-start gap-3 rounded-[10px] border px-3.5 py-3 ${
              consumptionTax === value
                ? "border-primary bg-primary-soft"
                : "border-border bg-surface"
            }`}
          >
            <input
              type="radio"
              name="consumptionTax"
              value={value}
              checked={consumptionTax === value}
              onChange={() => {
                setSelected(value);
                setMissingTax(false);
                setAccountingMethod(defaultAccountingMethod(value));
              }}
              className="mt-1 accent-[var(--primary)]"
            />
            <span>
              <span className="block font-bold">{CONSUMPTION_TAX_METHOD_LABELS[value]}</span>
              <span className="block text-[12px] text-muted">{CONSUMPTION_TAX_HELP[value]}</span>
            </span>
          </label>
        ))}
        {missingTax && !consumptionTax && (
          <p role="alert" className="text-danger">
            消費税の区分を選んでください
          </p>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-2" disabled={!consumptionTax || exempt}>
        <legend className="mb-1 text-[12px] font-bold text-muted">経理方式</legend>
        <div className="flex flex-wrap gap-2">
          {ACCOUNTING_METHODS.map((value) => (
            <label
              key={value}
              className={`inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border px-3.5 ${
                method === value ? "border-primary bg-primary-soft" : "border-border bg-surface"
              } ${exempt ? "cursor-not-allowed opacity-60" : ""}`}
            >
              <input
                type="radio"
                name="accountingMethod"
                value={value}
                checked={method === value}
                onChange={() => setAccountingMethod(value)}
                className="accent-[var(--primary)]"
              />
              {ACCOUNTING_METHOD_LABELS[value]}
            </label>
          ))}
        </div>
        {exempt ? (
          <p className="text-[12px] text-muted">免税の期は税込経理に決まっています</p>
        ) : null}
      </fieldset>

      {error && !error.fieldErrors.endDate ? (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {error.error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          variant="primary"
          onClick={() => (consumptionTax ? setConfirming(true) : setMissingTax(true))}
          disabled={
            !endDate ||
            !startDate ||
            endDate < startDate ||
            (moving &&
              (!Number.isInteger(Number(no)) ||
                Number(no) < 2 ||
                Number(no) > 200 ||
                startDate <= foundedOn))
          }
        >
          次へ
        </Button>
      </div>

      <ConfirmDialog
        open={confirming}
        title={`第 ${moving ? no : 1} 期を作ります`}
        confirmLabel="作成"
        pending={pending}
        error={error?.error ?? null}
        onCancel={() => setConfirming(false)}
        onConfirm={create}
      >
        <p className="num font-bold">{period}</p>
        <p className="mt-1 text-muted">
          {consumptionTax && CONSUMPTION_TAX_METHOD_LABELS[consumptionTax]} ·{" "}
          {ACCOUNTING_METHOD_LABELS[method]}
        </p>
        <p className="mt-3 text-[13px] text-muted">
          期間・消費税の区分・経理方式は、作成した後も 設定 › 会計期間 で変更できます。
        </p>
      </ConfirmDialog>
    </div>
  );
}
