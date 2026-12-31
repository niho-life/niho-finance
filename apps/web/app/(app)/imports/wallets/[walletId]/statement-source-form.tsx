"use client";

import { formatMonthDay, type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, describedBy, FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { clearStatementNoneAction, updateStatementSourceAction } from "../../statement-actions";

export function StatementSourceForm({
  walletId,
  statementUrl,
  statementReminder,
  statementNoneThrough,
}: {
  walletId: string;
  statementUrl: string | null;
  statementReminder: boolean;
  statementNoneThrough: CalendarDate | null;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const url = data.get("statementUrl");
    startTransition(async () => {
      const result = await updateStatementSourceAction({
        walletId,
        statementUrl: typeof url === "string" ? url : "",
        statementReminder: data.has("statementReminder"),
      });
      if (!result.ok) {
        setError(result.fieldErrors.statementUrl);
        if (!result.fieldErrors.statementUrl) toast(result.error, { tone: "error" });
        return;
      }
      setError(undefined);
      toast("明細の取り寄せの設定を保存しました");
      router.refresh();
    });
  }

  function clear() {
    startTransition(async () => {
      const result = await clearStatementNoneAction(walletId);
      if (!result.ok) {
        toast(result.error, { tone: "error" });
        return;
      }
      toast("取引なしを取り消しました");
      router.refresh();
    });
  }

  return (
    <>
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <FormField label="明細のページの URL" htmlFor={id} error={error} className="max-w-xl">
          <Input
            id={id}
            type="url"
            name="statementUrl"
            defaultValue={statementUrl ?? ""}
            maxLength={500}
            disabled={pending}
            {...describedBy(id, { error })}
          />
        </FormField>
        <Checkbox
          label="取り込み忘れを要対応に出す"
          name="statementReminder"
          defaultChecked={statementReminder}
          disabled={pending}
        />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={pending}>
            保存
          </Button>
        </div>
      </form>
      {statementNoneThrough && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <span>{formatMonthDay(statementNoneThrough)} まで取引なし</span>
          <Button size="sm" disabled={pending} onClick={clear}>
            取り消す
          </Button>
        </div>
      )}
    </>
  );
}
