"use client";

import type {
  ConsumptionFilingInputs,
  CorporateFilingInputs,
  CorporateFilingReport,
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
import { useSettingsForm } from "@/components/settings/settings-form";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { useToast } from "@/components/ui/toast";
import {
  saveConsumptionFilingAction,
  saveCorporateFilingAction,
  saveFilingShareholdersAction,
} from "./actions";
import { FilingTable } from "./filing-table";

function MoneyField({ name, label, value }: { name: string; label: string; value?: string }) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id}>
      <Input name={name} id={id} inputMode="numeric" defaultValue={value} />
    </FormField>
  );
}

function Known({ name, children, checked }: { name: string; children: string; checked: boolean }) {
  return <Checkbox name={name} defaultChecked={checked} label={children} />;
}

const classChoices = SIMPLIFIED_TAX_CLASSES.map((value) => ({
  value,
  label: SIMPLIFIED_TAX_CLASS_LABELS[value],
}));

export function CorporateFilingForm({
  fiscalYearId,
  inputs,
  mealEntries,
  hasInterim,
}: {
  fiscalYearId: string;
  inputs: CorporateFilingInputs;
  mealEntries: CorporateFilingReport["mealEntries"];
  hasInterim: boolean;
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
              <FilingTable
                name={key}
                label={key === "priorLosses" ? "過年度の初期明細" : "当期申告で確定した次期繰越"}
                columns={[
                  { label: "開始日", type: "date" },
                  { label: "終了日", type: "date" },
                  { label: "残額（円）", type: "money" },
                ]}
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
          <FilingTable
            name="meals"
            label="接待・社内飲食の明細"
            columns={[
              {
                label: "交際費の仕訳",
                choices: mealEntries.map((entry) => ({
                  value: entry.entryNo,
                  label: `${formatDate(entry.date)} ${entry.description} · ${formatYenDisplay(entry.amount)}円（No.${entry.entryNo}）`,
                })),
              },
              { label: "人数", type: "number" },
              {
                label: "飲食の区分",
                choices: [
                  { value: "external", label: "取引先などとの飲食" },
                  { value: "internal", label: "社内だけの飲食" },
                ],
              },
            ]}
            rows={(inputs.meals ?? []).map((row) => [
              row.entryNo,
              row.people,
              row.internal ? "internal" : "external",
            ])}
          />
          <Known name="confirmedMeals" checked={inputs.confirmedMeals === true}>
            飲食の明細を確認した
          </Known>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">別表五（二）</legend>
          <FilingTable
            name="taxPayments"
            label="租税公課の発生・納付"
            columns={[
              {
                label: "税目",
                choices: TAX_PAYMENT_ROWS.map(({ code, label }) => ({ value: code, label })),
              },
              { label: "期首未納（円）", type: "money" },
              { label: "当期発生（円）", type: "money" },
              { label: "充当金取崩し（円）", type: "money" },
              { label: "仮払い（円）", type: "money" },
              { label: "損金経理（円）", type: "money" },
            ]}
            rows={(inputs.taxPayments ?? []).map((row) => [
              row.code,
              row.opening,
              row.assessed,
              row.reserve,
              row.advance,
              row.expensed,
            ])}
          />
          <Known name="taxPaymentsKnown" checked={inputs.taxPayments !== undefined}>
            納付明細を確認した（発生・納付なしの場合を含む）
          </Known>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="mb-2 font-bold">
            {hasInterim ? "当期の中間申告と確定税額" : "当期の確定税額"}
          </legend>
          {hasInterim ? <input type="hidden" name="editInterim" value="1" /> : null}
          {FILING_TAXES.map(({ key, label }) => (
            <div key={key} className="grid gap-3 sm:grid-cols-2">
              {hasInterim ? (
                <MoneyField
                  name={`interim.${key}`}
                  label={`${label} 中間申告額（円）`}
                  value={inputs.interimAssessed?.[key]}
                />
              ) : null}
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
  const { props, error, pending, dirty } = useSettingsForm(saveFilingShareholdersAction, {
    onSuccess: () => toast("株主名簿を保存しました"),
  });
  return (
    <section
      id="filing-shareholders"
      className="mt-5 rounded-card border border-border bg-surface p-5"
    >
      <h2 className="font-bold">株主名簿</h2>
      <form className="mt-3 space-y-3" {...props}>
        <FilingTable
          name="shareholders"
          label="株主と保有株式"
          columns={[
            { label: "株主名" },
            { label: "同族グループ名" },
            { label: "株式数", type: "number" },
            { label: "保有開始日", type: "date" },
            { label: "保有終了日", type: "date", optional: true },
          ]}
          rows={shareholders.map((row) => [
            row.name,
            row.group,
            row.shares,
            row.since,
            row.until ?? "",
          ])}
        />
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        ) : null}
        <Button type="submit" variant="secondary" disabled={pending || !dirty}>
          {pending ? "保存中…" : "保存"}
        </Button>
      </form>
    </section>
  );
}

export function ConsumptionFilingForm({
  fiscalYearId,
  inputs,
  simple,
  classificationLines,
}: {
  fiscalYearId: string;
  inputs: ConsumptionFilingInputs;
  simple: boolean;
  classificationLines: readonly { entryNo: number; lineNo: number; description: string }[];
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
            <FilingTable
              name="byPartner"
              label="取引先の事業区分"
              columns={[{ label: "取引先名" }, { label: "事業区分", choices: classChoices }]}
              rows={(inputs.byPartner ?? []).map((item) => [item.match, item.taxClass])}
            />
            <FilingTable
              name="byItem"
              label="品目の事業区分"
              columns={[
                { label: "摘要と同じ品目名" },
                { label: "事業区分", choices: classChoices },
              ]}
              rows={(inputs.byItem ?? []).map((item) => [item.match, item.taxClass])}
            />
            <FilingTable
              name="overrides"
              label="仕訳行の事業区分"
              columns={[
                {
                  label: "売上の仕訳行",
                  choices: classificationLines.map(({ entryNo, lineNo, description }) => ({
                    value: `${entryNo}/${lineNo}`,
                    label: `${description}（No.${entryNo} 第${lineNo}行）`,
                  })),
                },
                { label: "事業区分", choices: classChoices },
              ]}
              rows={(inputs.overrides ?? []).map((item) => [
                `${item.entryNo}/${item.lineNo}`,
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
