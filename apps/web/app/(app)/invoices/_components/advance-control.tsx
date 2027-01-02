"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  advanceLimit,
  advanceStart,
  formatYen,
  parseYenInput,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { InvoiceFormOptions } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { formatYenDisplay } from "@/lib/format";
import { settleAdvanceAction } from "../actions";

export interface AdvanceControlModel {
  invoiceId: string;
  name: string;
  today: CalendarDate;
  wallets: { id: string; label: string }[];
  /** 返金 of a 前受金 (its remaining amount), or the 前受金 that can pay this invoice (18 §20.4, §20.5). */
  refund?: string;
  posting: CalendarDate;
  balance: string;
  sources: NonNullable<InvoiceFormOptions["advances"]>;
}

/** 前受金を充てる on an issued invoice, and 返金を登録 on a 前受金の請求書. */
export function AdvanceControl({ model }: { model: AdvanceControlModel }) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<ActionError | null>(null);
  const refund = model.refund !== undefined;
  const limitOf = (source?: (typeof model.sources)[number]) =>
    model.refund !== undefined
      ? BigInt(model.refund)
      : advanceLimit(BigInt(source?.remaining ?? "0"), BigInt(model.balance));
  const starting = (source = model.sources[0]) => ({
    sourceId: source?.invoiceId ?? "",
    walletId: model.wallets[0]?.id ?? "",
    paidOn: model.today as string,
    amount: formatYen(limitOf(source)),
    memo: "",
  });
  const [draft, setDraft] = useState(starting);
  const source = model.sources.find((item) => item.invoiceId === draft.sourceId);
  const label = refund ? "返金を登録" : "前受金を充てる";
  const amount = parseYenInput(draft.amount);
  const after = (value: string) => {
    const left = amount === null ? -1n : BigInt(value) - amount;
    return left < 0n ? "—" : formatYenDisplay(left);
  };
  const fields = new Set([
    "paidOn",
    "amount",
    ...(refund ? ["walletId", "memo"] : ["advanceInvoiceId"]),
  ]);
  const fieldError = (field: string) => error?.fieldErrors[field];
  const alerts = formLevelErrors(error, (field) => fields.has(field));

  function submit() {
    startTransition(async () => {
      const { paidOn, amount, memo, walletId, sourceId } = draft;
      const result = await settleAdvanceAction(
        model.invoiceId,
        refund ? "refund" : "advance",
        refund
          ? { paidOn, amount, memo, walletId }
          : { paidOn, amount, advanceInvoiceId: sourceId },
      );
      if (!result.ok) {
        if (result.refresh) {
          setOpen(false);
          toast(result.error);
          router.refresh();
        } else setError(result);
        return;
      }
      setOpen(false);
      const notice = result.notice ? `。${result.notice}` : "";
      toast((refund ? "返金を登録しました" : "前受金を充てました") + notice);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        size="sm"
        className="max-lg:min-h-11"
        onClick={() => {
          setDraft(starting());
          setError(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        description={model.name}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={pending}>
              キャンセル
            </Button>
            <Button variant="primary" onClick={submit} disabled={pending}>
              {pending ? "登録中…" : "登録"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          {alerts.length > 0 ? (
            <div
              role="alert"
              className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger"
            >
              {alerts.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </div>
          ) : null}
          {refund ? (
            <FormField
              label="口座"
              htmlFor={`${id}-wallet`}
              required
              error={fieldError("walletId")}
            >
              <Select
                id={`${id}-wallet`}
                value={draft.walletId}
                onChange={(event) => setDraft({ ...draft, walletId: event.currentTarget.value })}
              >
                {model.wallets.map((wallet) => (
                  <option key={wallet.id} value={wallet.id}>
                    {wallet.label}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : (
            <FormField
              label="前受金"
              htmlFor={`${id}-source`}
              required
              error={fieldError("advanceInvoiceId")}
            >
              <Select
                id={`${id}-source`}
                value={draft.sourceId}
                onChange={(event) => {
                  const next = model.sources.find(
                    (item) => item.invoiceId === event.currentTarget.value,
                  );
                  setDraft({
                    ...draft,
                    sourceId: event.currentTarget.value,
                    amount: formatYen(limitOf(next)),
                  });
                }}
              >
                {model.sources.map((item) => (
                  <option key={item.invoiceId} value={item.invoiceId}>
                    {item.number} {item.name}（残り {formatYenDisplay(BigInt(item.remaining))} 円）
                  </option>
                ))}
              </Select>
            </FormField>
          )}
          <FormField
            label={refund ? "返金日" : "充当日"}
            htmlFor={`${id}-paid-on`}
            required
            error={fieldError("paidOn")}
          >
            <Input
              id={`${id}-paid-on`}
              type="date"
              min={source ? advanceStart(model.posting, source.lastPaid) : undefined}
              max={model.today}
              value={draft.paidOn}
              onChange={(event) => setDraft({ ...draft, paidOn: event.currentTarget.value })}
            />
          </FormField>
          <FormField
            label={refund ? "返金額（円）" : "充当額（円）"}
            htmlFor={`${id}-amount`}
            required
            error={fieldError("amount")}
          >
            <MoneyInput
              id={`${id}-amount`}
              value={draft.amount}
              onValueChange={(amount) => setDraft({ ...draft, amount })}
            />
          </FormField>
          <p aria-live="polite" className="text-[14px]">
            {refund ? null : (
              <>
                登録後の残高 <span className="num font-bold">{after(model.balance)}</span> 円 ·{" "}
              </>
            )}
            {refund ? "登録後の前受金の残り" : "前受金の残り"}{" "}
            <span className="num font-bold">{after(model.refund ?? source?.remaining ?? "0")}</span>{" "}
            円
          </p>
          {refund ? (
            <FormField label="メモ" htmlFor={`${id}-memo`} error={fieldError("memo")}>
              <Input
                id={`${id}-memo`}
                maxLength={200}
                value={draft.memo}
                onChange={(event) => setDraft({ ...draft, memo: event.currentTarget.value })}
              />
            </FormField>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}
