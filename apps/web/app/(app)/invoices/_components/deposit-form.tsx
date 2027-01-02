"use client";

import { type CalendarDate, formatYenInput, parseYenInput } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { reconcileDepositAction } from "../deposit-actions";
import { suggestAllocations } from "./suggest-allocations";

type Choice = {
  id: string;
  partnerId: string;
  kind: "invoice" | "trade";
  title: string;
  partnerName: string;
  dueDate: CalendarDate | null;
  applicationDate: CalendarDate | null;
  balance: string;
  matchesPartner: boolean;
};
const yen = (amount: bigint) => `${formatYenDisplay(amount)} 円`;

export function DepositForm({
  statementId,
  remaining,
  choices,
  targetId,
  fromActions,
  resultUrl,
}: {
  statementId: string;
  remaining: string;
  choices: readonly Choice[];
  targetId?: string | undefined;
  fromActions: boolean;
  resultUrl: string;
}) {
  const [suggested] = useState(() => suggestAllocations(choices, BigInt(remaining), targetId));
  const inlineReview = fromActions && suggested.length > 0;
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      choices
        .filter((row) => suggested.includes(row.id))
        .map((row) => [row.id, formatYenInput(BigInt(row.balance))]),
    ),
  );
  const [feeText, setFeeText] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const previewed = choices.flatMap((item) => {
    const value = values[item.id]?.trim();
    return value ? [{ ...item, amount: parseYenInput(value) }] : [];
  });
  const fee = feeText.trim() ? parseYenInput(feeText) : 0n;
  const total = previewed.reduce((sum, item) => sum + (item.amount ?? 0n), 0n);
  const left = BigInt(remaining) - total + (fee ?? 0n);
  const first = previewed[0];
  const amountsInvalid = previewed.some(
    ({ amount, balance }) => amount === null || amount <= 0n || amount > BigInt(balance),
  );
  const problem = !first
    ? "入金先と金額を入力してください"
    : amountsInvalid
      ? "取引の未入金額を超えない金額を入力してください"
      : fee === null || fee < 0n || fee >= (first.amount ?? 0n)
        ? "振込手数料は、最初の取引の配分額未満で入力してください"
        : left < 0n
          ? "配分する額が明細の未照合残額を超えています"
          : null;

  function confirm() {
    if (pending || problem || fee === null) return;
    startTransition(async () => {
      const result = await reconcileDepositAction(statementId, {
        expectedRemaining: remaining,
        fee: fee.toString(),
        allocations: previewed.map((item) => ({
          id: item.id,
          kind: item.kind,
          expectedBalance: item.balance,
          applied: item.amount?.toString(),
        })),
      });
      if (!result.ok) {
        if (result.refresh) {
          setOpen(false);
          setValues({});
          setFeeText("");
          toast(result.error);
        } else {
          setError(result.formError ?? Object.values(result.fieldErrors)[0] ?? result.error);
        }
        router.refresh();
        return;
      }
      if (result.data.remembered)
        toast(
          `入金を登録しました。振込名義「${result.data.remembered}」を覚えました${result.notice ? `。${result.notice}` : ""}`,
        );
      else if (result.notice) toast(result.notice);
      const path = new URL(resultUrl, window.location.origin);
      path.searchParams.set("result", result.data.groupId);
      router.replace(path.pathname + path.search);
      router.refresh();
      setValues({});
      setFeeText("");
      setOpen(false);
    });
  }

  const toast = useToast();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const search = query.normalize("NFKC").trim().toLowerCase();
  const matching = choices.filter((row) => row.matchesPartner || row.id === targetId);
  const primary = search
    ? choices.filter((row) =>
        [row.title, row.partnerName].some((text) =>
          text.normalize("NFKC").toLowerCase().includes(search),
        ),
      )
    : matching.length
      ? matching
      : choices;
  const others = !search && matching.length ? choices.filter((row) => !primary.includes(row)) : [];

  function renderChoice(choice: Choice) {
    const field = `allocation-${choice.id}`;
    return (
      <div
        key={choice.id}
        className="grid grid-cols-[minmax(0,1fr)_minmax(6rem,8rem)] items-start gap-2 border-t border-border py-3"
      >
        <div className="min-w-0">
          <p className="font-bold break-words">{choice.title}</p>
          <p className="text-[13px] break-words text-muted">{choice.partnerName}</p>
          {choice.dueDate ? (
            <p className="text-[13px] text-muted">期日 {formatDate(choice.dueDate)}</p>
          ) : null}
          <p className="num text-[13px]">未入金 {yen(BigInt(choice.balance))}</p>
        </div>
        <FormField label="配分額（円）" htmlFor={field}>
          <MoneyInput
            id={field}
            aria-label={`${choice.title}への配分額`}
            value={values[choice.id] ?? ""}
            placeholder="0"
            onValueChange={(text) => {
              setError(undefined);
              setValues((current) => ({ ...current, [choice.id]: text }));
            }}
          />
        </FormField>
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (problem) {
          setError(problem);
          return;
        }
        setError(undefined);
        if (inlineReview) confirm();
        else setOpen(true);
      }}
      className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
    >
      <section className="min-w-0 rounded-xl border border-border p-3">
        <h2 className="mb-2 font-bold">入金先と配分額</h2>
        {matching.some((row) => row.matchesPartner && suggested.includes(row.id)) ? (
          <p className="mb-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
            取引先と金額が一致した候補を入力しました。変更できます
          </p>
        ) : null}
        <Input
          type="search"
          aria-label="入金先の検索"
          placeholder="取引先・内容・請求番号"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {search && !primary.length ? (
          <p className="py-2 text-sm">該当する取引がありません</p>
        ) : null}
        {primary.map(renderChoice)}
        {others.length ? (
          <details className="mb-3 border-t border-border pt-3">
            <summary className="cursor-pointer text-[13px] font-bold">ほかの取引を表示</summary>
            {others.map(renderChoice)}
          </details>
        ) : null}
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-[13px] font-bold">振込手数料を入力</summary>
          <div className="mt-2">
            <FormField label="振込手数料（円）" htmlFor="deposit-fee">
              <MoneyInput
                id="deposit-fee"
                className="max-w-44"
                value={feeText}
                onValueChange={(text) => {
                  setFeeText(text);
                  setError(undefined);
                }}
              />
            </FormField>
            <p className="mt-1 text-[13px] text-muted">
              銀行で差し引かれた額を入力すると、最初の取引に手数料を計上します
            </p>
          </div>
        </details>
      </section>
      <section className="rounded-xl border border-border p-3">
        <h2 className="mb-2 font-bold">照合後の内訳</h2>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 text-[14px]">
          <dt>取引への配分額</dt>
          <dd className="num text-right">{yen(total)}</dd>
          <dt>振込手数料</dt>
          <dd className="num text-right">{yen(fee ?? 0n)}</dd>
          <dt>明細の未照合残額</dt>
          <dd className="num text-right font-bold">{yen(left)}</dd>
          {inlineReview && !amountsInvalid
            ? previewed.map((item) => (
                <div key={item.id} className="contents">
                  <dt>{item.title}の登録後残高</dt>
                  <dd className="num text-right">
                    {yen(BigInt(item.balance) - (item.amount ?? 0n))}
                  </dd>
                </div>
              ))
            : null}
        </dl>
        {previewed.map((item) =>
          item.applicationDate ? (
            <p key={item.id} className="mt-2 break-words text-[14px]">
              {item.title} · 前受金として登録し、{formatDate(item.applicationDate)}{" "}
              に売掛金へ充てます
            </p>
          ) : null,
        )}
        {error && !open ? (
          <p role="alert" className="mt-2 text-[13px] text-danger">
            {error}
          </p>
        ) : null}
        <Button type="submit" variant="primary" className="mt-3" disabled={pending}>
          {pending ? "登録中…" : inlineReview ? "登録" : "照合内容を確認"}
        </Button>
      </section>
      <ConfirmDialog
        open={open}
        pending={pending}
        title="入金照合の確認"
        confirmLabel="入金を照合する"
        onConfirm={confirm}
        onCancel={() => {
          setOpen(false);
          setError(undefined);
        }}
        error={error ?? null}
      >
        <ul className="divide-y divide-border">
          {previewed.map((item) => (
            <li key={item.id} className="flex justify-between gap-2 py-2">
              <span className="min-w-0 break-words">
                {item.title}
                {item.applicationDate ? (
                  <span className="block text-sm">
                    前受金として登録し、{formatDate(item.applicationDate)} に売掛金へ充てます
                  </span>
                ) : null}
              </span>
              <span className="num shrink-0">{yen(item.amount ?? 0n)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[13px]">
          振込手数料 {yen(fee ?? 0n)} ・ 未照合残額 {yen(left)}
        </p>
      </ConfirmDialog>
    </form>
  );
}
