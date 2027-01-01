"use client";

import { withdrawalCancellation } from "@/app/(app)/payables/_components/withdrawal-cancellation";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { cancelManualTrade, recordTradeSettlement } from "./actions";

export function ManualTradeSettlementForm({
  tradeId,
  incoming,
  wallets,
  date,
  dateHelp,
  earliest,
  amount: initialAmount,
}: {
  tradeId: string;
  incoming: boolean;
  wallets: { id: string; label: string }[];
  date: string;
  dateHelp?: string;
  earliest: string;
  amount: string;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  const [changed, setChanged] = useState(false);
  const label = incoming ? "入金" : "支払";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    startTransition(async () => {
      const result = await recordTradeSettlement(tradeId, values);
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      toast(`${label}を登録しました`);
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      className="grid gap-3 rounded-card border border-border p-4 sm:grid-cols-2"
    >
      <h2 className="font-bold sm:col-span-2">{label}登録</h2>
      {formLevelErrors(error, (field) =>
        ["paidOn", "walletId", "amount", "fee"].includes(field),
      ).map((message) => (
        <p key={message} role="alert" className="text-sm text-danger sm:col-span-2">
          {message}
        </p>
      ))}
      <FormField
        label={`${label}日`}
        htmlFor={`${id}-date`}
        error={error?.fieldErrors.paidOn}
        help={changed ? undefined : dateHelp}
        required
      >
        <Input
          id={`${id}-date`}
          type="date"
          name="paidOn"
          onChange={() => setChanged(true)}
          defaultValue={date}
          min={earliest}
        />
      </FormField>
      <FormField
        label={incoming ? "入金先" : "支払元"}
        htmlFor={`${id}-wallet`}
        error={error?.fieldErrors.walletId}
        required
      >
        <Select id={`${id}-wallet`} name="walletId" defaultValue="">
          <option value="">選んでください</option>
          {wallets.map((wallet) => (
            <option key={wallet.id} value={wallet.id}>
              {wallet.label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField
        label={incoming ? "入金額（円）" : "出金額（円）"}
        htmlFor={`${id}-amount`}
        error={error?.fieldErrors.amount}
        required
      >
        <MoneyInput id={`${id}-amount`} name="amount" defaultValue={initialAmount} />
      </FormField>
      {incoming ? (
        <FormField
          label="差し引かれた振込手数料（円）"
          htmlFor={`${id}-fee`}
          error={error?.fieldErrors.fee}
        >
          <MoneyInput id={`${id}-fee`} name="fee" />
        </FormField>
      ) : null}
      <div className="flex justify-end sm:col-span-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "登録中…" : `${label}を登録`}
        </Button>
      </div>
    </form>
  );
}

export function CancelManualTradeButton({
  id,
  kind,
  label,
  withdrawalPayments,
}: {
  withdrawalPayments?: Parameters<typeof withdrawalCancellation>[0];
  id: string;
  kind: "trade" | "settlement" | "carried";
  label: string;
}) {
  const reasonId = useId();
  const group = withdrawalCancellation(withdrawalPayments);
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setReason("");
          setError(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        title={label}
        confirmLabel={group?.confirmLabel ?? "取り消す"}
        variant="danger"
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          startTransition(async () => {
            const result = await cancelManualTrade(kind, id, reason);
            if (!result.ok) {
              setError(result.fieldErrors.reason ?? result.error);
              return;
            }
            setOpen(false);
            toast("取り消しの仕訳を登録しました");
            router.refresh();
          })
        }
      >
        {group?.content}
        <FormField label="理由" htmlFor={reasonId} required>
          <Textarea
            id={reasonId}
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
        </FormField>
      </ConfirmDialog>
    </>
  );
}
