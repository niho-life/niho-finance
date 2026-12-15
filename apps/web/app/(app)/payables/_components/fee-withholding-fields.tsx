"use client";

import {
  calculateFeeWithholding,
  feeWithholdingDeadline,
  FEE_WITHHOLDING_KINDS,
  FEE_WITHHOLDING_LABELS,
  isCalendarDate,
  parseYenInput,
  type FeeWithholdingKind,
} from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { useToast } from "@/components/ui/toast";
import { updatePayableFeeAction } from "../actions";

export type FeeDraft = {
  kind: FeeWithholdingKind | "unknown" | "none";
  baseAmount: string;
  invoiceTax: string;
  useInvoice: boolean;
  reason: string;
  specialDue: boolean;
};

export function defaultFeeDraft(kind?: FeeWithholdingKind | null): FeeDraft {
  return {
    kind: kind ?? "none",
    baseAmount: "",
    invoiceTax: "",
    useInvoice: false,
    reason: "",
    specialDue: false,
  };
}

export function feeDraftInput(value: FeeDraft) {
  return {
    kind: value.kind,
    baseAmount: value.baseAmount,
    overrideTax: value.useInvoice ? value.invoiceTax : "",
    reason: value.reason,
    specialDue: value.specialDue,
  };
}

export function FeeWithholdingFields({
  value,
  change,
  defaultKind,
  gross,
  date,
  headcount,
}: {
  value: FeeDraft;
  change: (value: FeeDraft) => void;
  defaultKind?: FeeWithholdingKind | null;
  gross: bigint | null;
  date: string;
  headcount: number;
}) {
  const id = useId();
  const kind = FEE_WITHHOLDING_KINDS.find((kind) => kind === value.kind);
  const base = value.baseAmount ? parseYenInput(value.baseAmount) : gross;
  const calculated =
    kind && base !== null && base >= 0n && gross !== null && base <= gross
      ? calculateFeeWithholding(kind, base)
      : null;
  const inInvoice = value.invoiceTax ? parseYenInput(value.invoiceTax) : null;
  const deadline =
    kind && isCalendarDate(date)
      ? feeWithholdingDeadline(date, kind, value.specialDue, headcount)
      : null;
  const tax = value.useInvoice ? inInvoice : calculated;
  const mismatch = inInvoice !== null && calculated !== null && inInvoice !== calculated;
  const patch = (fields: Partial<FeeDraft>) => change({ ...value, ...fields });
  const specialEligible = kind && kind !== "creative" && headcount < 10;

  return (
    <fieldset className="col-span-full grid min-w-0 gap-3 border-t border-border pt-3">
      <legend className="mb-2 font-bold">源泉徴収</legend>
      <FormField label="報酬の種類" htmlFor={`${id}-kind`}>
        <Select
          id={`${id}-kind`}
          value={value.kind}
          onChange={(event) =>
            patch({ kind: event.currentTarget.value as FeeDraft["kind"], useInvoice: false })
          }
        >
          {FEE_WITHHOLDING_KINDS.map((type) => (
            <option key={type} value={type}>
              {FEE_WITHHOLDING_LABELS[type]}
            </option>
          ))}
          <option value="none">源泉徴収しない仕事</option>
          <option value="unknown">分からない</option>
        </Select>
      </FormField>
      {kind ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              label="対象額（円）"
              htmlFor={`${id}-base`}
              help="消費税が分けて書かれている場合は税抜の報酬額を入力します"
            >
              <Input
                id={`${id}-base`}
                inputMode="numeric"
                value={value.baseAmount}
                placeholder="請求額"
                onChange={(event) => patch({ baseAmount: event.currentTarget.value })}
              />
            </FormField>
            <FormField label="請求書に記載された源泉所得税（任意・円）" htmlFor={`${id}-invoice`}>
              <Input
                id={`${id}-invoice`}
                inputMode="numeric"
                value={value.invoiceTax}
                onChange={(event) =>
                  patch({ invoiceTax: event.currentTarget.value, useInvoice: false })
                }
              />
            </FormField>
          </div>
          {mismatch ? (
            <FormField label="登録する源泉所得税" htmlFor={`${id}-choose`}>
              <Select
                id={`${id}-choose`}
                value={value.useInvoice ? "invoice" : "calculation"}
                onChange={(event) => patch({ useInvoice: event.currentTarget.value === "invoice" })}
              >
                <option value="calculation">計算 {formatYenDisplay(calculated)} 円</option>
                <option value="invoice">請求書 {formatYenDisplay(inInvoice)} 円</option>
              </Select>
            </FormField>
          ) : null}
          {specialEligible ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={value.specialDue}
                onChange={(event) => patch({ specialDue: event.currentTarget.checked })}
              />
              納期の特例の承認を受けている
            </label>
          ) : null}
          {tax !== null && gross !== null && tax < gross ? (
            <dl className="grid gap-1 text-sm">
              {(
                [
                  ["源泉所得税", `${formatYenDisplay(tax)} 円`],
                  ["差し引いて支払う額", `${formatYenDisplay(gross - tax)} 円`],
                  [
                    "納付の期限（予定）",
                    deadline ? formatDate(deadline.dueDate) : "支払日から算出",
                  ],
                ] as const
              ).map(([label, result]) => (
                <div key={label} className="flex flex-wrap justify-between gap-x-4">
                  <dt>{label}</dt>
                  <dd className="num">{result}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <p className="text-xs text-muted">
            {kind === "judicial_scrivener"
              ? "1 回 1 万円を控除した対象額に 10.21% を掛けます。"
              : "1 回 100 万円までは 10.21%、超える部分は 20.42% です。"}
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="justify-self-start"
            onClick={() => patch({ kind: "none", useInvoice: false })}
          >
            今回は源泉徴収しない
          </Button>
        </>
      ) : null}
      {value.kind === "unknown" ? (
        <p className="text-sm text-muted">登録後、要対応から報酬の種類を確かめられます。</p>
      ) : null}
      {(kind && value.useInvoice) || (value.kind === "none" && defaultKind) ? (
        <FormField label="理由" htmlFor={`${id}-reason`} required>
          <Input
            id={`${id}-reason`}
            value={value.reason}
            onChange={(event) => patch({ reason: event.currentTarget.value })}
          />
        </FormField>
      ) : null}
    </fieldset>
  );
}

export function EditFeeWithholding({
  documentId,
  initial,
  amount,
  date,
  headcount,
  defaultKind,
}: {
  documentId: string;
  initial: FeeDraft;
  amount: string;
  date: string;
  headcount: number;
  defaultKind?: FeeWithholdingKind | null;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();

  return (
    <section id="fee-withholding" className="mt-6">
      <details open={initial.kind === "unknown" ? true : undefined}>
        <summary className="cursor-pointer font-bold">源泉徴収の設定</summary>
        <form
          className="mt-3 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            start(async () => {
              const result = await updatePayableFeeAction(documentId, feeDraftInput(value));
              if (result.ok) {
                setError(null);
                toast("源泉徴収の設定を保存しました");
              } else setError(result.error);
            });
          }}
        >
          <FeeWithholdingFields
            value={value}
            change={setValue}
            defaultKind={defaultKind}
            gross={BigInt(amount)}
            date={date}
            headcount={headcount}
          />
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div>
            <Button type="submit" disabled={pending}>
              源泉徴収の設定を保存する
            </Button>
          </div>
        </form>
      </details>
    </section>
  );
}
