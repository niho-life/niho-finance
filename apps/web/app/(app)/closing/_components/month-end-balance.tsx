"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/lib/format";
import { recordMonthlyWalletBalanceAction } from "../actions";

export function MonthEndBalance({
  walletId,
  name,
  date,
  initial,
}: {
  walletId: string;
  name: string;
  date: string;
  initial: string;
}) {
  const id = useId();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setOpen(true);
          setError("");
        }}
      >
        月末の残高を入れる
      </Button>
      <Sheet
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        title="月末の残高"
        description={`${name} · ${formatDate(date)}`}
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("amount");
            const amount = typeof value === "string" ? value : "";
            start(async () => {
              const result = await recordMonthlyWalletBalanceAction(walletId, date, amount);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              setOpen(false);
              toast("月末の残高を保存しました");
            });
          }}
        >
          <FormField label="残高（円）" htmlFor={id}>
            <Input id={id} name="amount" inputMode="decimal" defaultValue={initial} required />
          </FormField>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending} variant="primary">
            {pending ? "保存中…" : "残高を保存する"}
          </Button>
        </form>
      </Sheet>
    </>
  );
}
