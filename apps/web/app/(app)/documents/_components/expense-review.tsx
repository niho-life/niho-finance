"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Select as FormSelect } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { postEvidenceStatementAction } from "../statement-action";

interface Option {
  value: string;
  label: string;
}

export interface ExpenseReviewProps {
  documentId: string;
  date: string;
  amount: string;
  partner: string;
  partnerId: string | null;
  lines: Option[];
  accounts: Option[];
  taxes: Option[];
  segments: Option[];
  segmentId: string;
  readAt: string;
  accountId: string;
  taxCategoryCode: string;
  hasExistingCandidates: boolean;
  nextHref: string;
}

export function ExpenseReview(props: ExpenseReviewProps) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    startTransition(async () => {
      setError(null);
      const result = await postEvidenceStatementAction({
        ...values,
        documentId: props.documentId,
        date: props.date,
        amount: props.amount,
        partner: props.partner,
        partnerId: props.partnerId,
        readAt: props.readAt,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast("明細から計上し、証憑を紐づけました");
      router.push(props.nextHref);
    });
  }

  return (
    <section
      className="rounded-[var(--radius)] border border-border p-3"
      aria-labelledby="expense-review"
    >
      <h2 id="expense-review" className="mb-2 text-[15px] font-extrabold">
        経費の確認
      </h2>
      <p className="mb-2 text-[13px]">
        {props.date.replaceAll("-", "/")} · {props.partner} ·{" "}
        {Number(props.amount).toLocaleString("ja-JP")} 円
      </p>
      {props.hasExistingCandidates ? (
        <p className="mb-2 text-[12px] text-muted">
          同じ金額の取引候補もあります。登録済みの取引には下の候補から添付できます。
        </p>
      ) : null}
      <form className="grid gap-2" onSubmit={submit}>
        <Select
          label="未処理の支出明細"
          name="statementId"
          options={props.lines}
          initial={
            props.lines.length === 1 && !props.hasExistingCandidates
              ? props.lines[0]?.value
              : undefined
          }
        />
        <Select
          label="勘定科目"
          name="accountId"
          options={props.accounts}
          initial={props.accountId}
        />
        <Select
          label="税区分"
          name="taxCategoryCode"
          options={props.taxes}
          initial={props.taxCategoryCode}
        />
        <Select label="部門" name="segmentId" options={props.segments} initial={props.segmentId} />
        {error ? (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={saving}>
            {saving ? "計上中…" : "明細から計上する"}
          </Button>
        </div>
      </form>
    </section>
  );
}

function Select({
  label,
  name,
  options,
  initial,
}: {
  label: string;
  name: string;
  options: Option[];
  initial?: string | undefined;
}) {
  return (
    <label className="grid min-w-0 gap-1 text-[12px] font-bold">
      {label}
      <FormSelect
        className="min-w-0"
        name={name}
        defaultValue={initial && options.some(({ value }) => value === initial) ? initial : ""}
        required
      >
        <option value="">選ぶ</option>
        {options.map(({ value, label: text }) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </FormSelect>
    </label>
  );
}
