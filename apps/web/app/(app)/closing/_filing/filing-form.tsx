"use client";

import type {
  ConsumptionFilingInputs,
  CorporateFilingInputs,
  FilingShareholder,
} from "@niho-finance/reports";
import {
  FILING_ADJUSTMENTS,
  FILING_TAXES,
  TAX_PAYMENT_ROWS,
  SIMPLIFIED_TAX_CLASSES,
  SIMPLIFIED_TAX_CLASS_LABELS,
} from "@niho-finance/reports";
import { useId } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import {
  saveConsumptionFilingAction,
  saveCorporateFilingAction,
  saveFilingShareholdersAction,
} from "./actions";

function MoneyField({ name, label, value }: { name: string; label: string; value?: string }) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id}>
      <Input name={name} id={id} inputMode="numeric" defaultValue={value} />
    </FormField>
  );
}

function Known({ name, children, checked }: { name: string; children: string; checked: boolean }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox name={name} defaultChecked={checked} />
      {children}
    </label>
  );
}

function TableInput({
  name,
  label,
  help,
  rows,
}: {
  name: string;
  label: string;
  help: string;
  rows: readonly (readonly (string | number)[])[];
}) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id} help={help}>
      <Textarea
        name={name}
        id={id}
        rows={3}
        defaultValue={rows.map((row) => row.join(" | ")).join("\n")}
      />
    </FormField>
  );
}

export function CorporateFilingForm({
  fiscalYearId,
  inputs,
}: {
  fiscalYearId: string;
  inputs: CorporateFilingInputs;
}) {
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(
    saveCorporateFilingAction.bind(null, fiscalYearId),
    {
      reset: false,
      onSuccess: () => toast("申告の入力を保存しました"),
    },
  );
  return (
    <details id="filing-inputs" className="rounded-card border border-border bg-surface p-4">
      <summary className="cursor-pointer text-sm font-bold">申告の入力</summary>
      <form onSubmit={onSubmit} className="mt-4 space-y-4">
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">別表四・五（一）・六（一）</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {FILING_ADJUSTMENTS.map(({ key, name }) => (
              <MoneyField
                key={key}
                name={`adjustment.${key}`}
                label={name}
                value={inputs.adjustments?.[key]}
              />
            ))}
            <MoneyField
              name="openingReserve"
              label="期首の利益積立金額（円）"
              value={inputs.openingReserve}
            />
            <MoneyField
              name="interestTax"
              label="預貯金の利子等の源泉所得税額（円）"
              value={inputs.interestTax}
            />
          </div>
          <Known name="confirmedAdjustments" checked={inputs.confirmedAdjustments === true}>
            加算・減算の入力を確認した
          </Known>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">別表七（一）</legend>
          {(["priorLosses", "carriedLosses"] as const).map((key) => (
            <div key={key} className="space-y-2">
              <TableInput
                name={key}
                label={key === "priorLosses" ? "過年度の初期明細" : "当期申告で確定した次期繰越"}
                help="1行に、発生期の開始日 | 終了日 | 残額（円）"
                rows={(inputs[key] ?? []).map((row) => [row.startDate, row.endDate, row.remaining])}
              />
              <Known name={`${key}Known`} checked={inputs[key] !== undefined}>
                明細を確認した（残額なしの場合を含む）
              </Known>
            </div>
          ))}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">別表十五</legend>
          <TableInput
            name="meals"
            label="接待・社内飲食の明細"
            help="1行に、交際費の仕訳番号 | 人数 | 社内（社内飲食の場合）"
            rows={(inputs.meals ?? []).map((row) =>
              row.internal ? [row.entryNo, row.people, "社内"] : [row.entryNo, row.people],
            )}
          />
          <Known name="confirmedMeals" checked={inputs.confirmedMeals === true}>
            飲食の明細を確認した
          </Known>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">別表五（二）</legend>
          <TableInput
            name="taxPayments"
            label="租税公課の発生・納付"
            help="1行に、欄番号 | 期首未納 | 当期発生 | 充当金取崩し | 仮払い | 損金経理（各円）"
            rows={(inputs.taxPayments ?? []).map((row) => [
              row.code,
              row.opening,
              row.assessed,
              row.reserve,
              row.advance,
              row.expensed,
            ])}
          />
          <details className="text-sm text-muted">
            <summary className="cursor-pointer">欄番号を確認</summary>
            <ul>
              {TAX_PAYMENT_ROWS.map((row) => (
                <li key={row.code}>
                  {row.code} {row.label}
                </li>
              ))}
            </ul>
          </details>
          <Known name="taxPaymentsKnown" checked={inputs.taxPayments !== undefined}>
            納付明細を確認した（発生・納付なしの場合を含む）
          </Known>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">当期の中間申告と確定税額</legend>
          {FILING_TAXES.map(({ key, label }) => (
            <div key={key} className="grid gap-3 sm:grid-cols-2">
              <MoneyField
                name={`interim.${key}`}
                label={`${label} 中間申告額（円）`}
                value={inputs.interimAssessed?.[key]}
              />
              <MoneyField
                name={`final.${key}`}
                label={`${label} 確定年税額（円）`}
                value={inputs.finalTaxes?.[key]}
              />
            </div>
          ))}
        </fieldset>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? "保存中…" : "申告の入力を保存"}
        </Button>
      </form>
    </details>
  );
}

export function FilingShareholdersForm({
  shareholders,
}: {
  shareholders: readonly FilingShareholder[];
}) {
  const toast = useToast();
  const { onSubmit, error, pending } = useFormSubmit(saveFilingShareholdersAction, {
    reset: false,
    onSuccess: () => toast("株主名簿を保存しました"),
  });
  return (
    <section
      id="filing-shareholders"
      className="mt-5 rounded-card border border-border bg-surface p-5"
    >
      <h2 className="font-bold">株主名簿</h2>
      <form className="mt-3 space-y-3" onSubmit={onSubmit}>
        <TableInput
          name="shareholders"
          label="株主と保有株式"
          help="1行に、株主名 | 同族グループ名 | 株式数 | 保有開始日 | 保有終了日（終了日の保有分から除外）"
          rows={shareholders.map((row) =>
            row.until
              ? [row.name, row.group, row.shares, row.since, row.until]
              : [row.name, row.group, row.shares, row.since],
          )}
        />
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? "保存中…" : "株主名簿を保存"}
        </Button>
      </form>
    </section>
  );
}

export function ConsumptionFilingForm({
  fiscalYearId,
  inputs,
  simple,
}: {
  fiscalYearId: string;
  inputs: ConsumptionFilingInputs;
  simple: boolean;
}) {
  const id = useId();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(
    saveConsumptionFilingAction.bind(null, fiscalYearId),
    {
      reset: false,
      onSuccess: () => toast("消費税の入力を保存しました"),
    },
  );
  return (
    <details className="rounded-card border border-border bg-surface p-4" id="consumption-inputs">
      <summary className="cursor-pointer text-sm font-bold">消費税の入力</summary>
      <form onSubmit={onSubmit} className="mt-3 grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <MoneyField
            name="interimNational"
            label="中間納付税額（国税・円）"
            value={inputs.interimNational}
          />
          <MoneyField
            name="interimLocal"
            label="中間納付譲渡割額（地方・円）"
            value={inputs.interimLocal}
          />
          <MoneyField
            name="finalNational"
            label="確定消費税額（国税の年税額・円）"
            value={inputs.finalNational}
          />
        </div>
        <Known name="voluntaryInterim" checked={inputs.voluntaryInterim === true}>
          任意の中間申告を届け出た
        </Known>
        <Known name="ordinaryTransactions" checked={inputs.ordinaryTransactions === true}>
          棚卸資産・固定資産の調整、特定課税仕入れ、貸倒れの該当なしを確認した
        </Known>
        {simple ? (
          <>
            <FormField label="事業区分の既定" htmlFor={id}>
              <Select id={id} name="classDefault" defaultValue={inputs.classDefault ?? ""}>
                <option value="">決算書の設定を使う</option>
                {SIMPLIFIED_TAX_CLASSES.map((value) => (
                  <option key={value} value={value}>
                    {SIMPLIFIED_TAX_CLASS_LABELS[value]}
                  </option>
                ))}
              </Select>
            </FormField>
            <TableInput
              name="byPartner"
              label="取引先の事業区分"
              help="1行に、取引先名 | 事業区分（1〜6）"
              rows={(inputs.byPartner ?? []).map((item) => [item.match, item.taxClass])}
            />
            <TableInput
              name="byItem"
              label="品目の事業区分"
              help="1行に、摘要と同じ品目名 | 事業区分（1〜6）"
              rows={(inputs.byItem ?? []).map((item) => [item.match, item.taxClass])}
            />
            <TableInput
              name="overrides"
              label="仕訳行の事業区分"
              help="1行に、仕訳番号 | 行番号 | 事業区分（1〜6）"
              rows={(inputs.overrides ?? []).map((item) => [
                item.entryNo,
                item.lineNo,
                item.taxClass,
              ])}
            />
          </>
        ) : (
          <Known name="proportional" checked={inputs.proportional === true}>
            全額控除の対象外の場合は一括比例配分方式を使う
          </Known>
        )}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        ) : null}
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "保存中…" : "消費税の入力を保存"}
          </Button>
        </div>
      </form>
    </details>
  );
}
