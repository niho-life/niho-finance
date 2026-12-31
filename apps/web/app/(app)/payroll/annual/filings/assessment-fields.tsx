"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { yearMonthLabel, type MonthlyRemuneration } from "@niho-finance/payroll";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";
import { saveAssessmentDaysAction, saveRevisionNoticeAction } from "../../actions";

type MonthDays = Pick<MonthlyRemuneration, "month" | "baseDays" | "suggestedDays">;

function useSave() {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  function save(run: () => Promise<ActionResult>, done: string, after?: () => void) {
    setError("");
    start(async () => {
      const result = await run();
      if (!result.ok) return setError(result.error);
      toast(done);
      after?.();
      router.refresh();
    });
  }
  return { pending, error, setError, save };
}

const Problem = ({ children }: { children: string }) =>
  children ? (
    <p className="text-danger break-words" role="alert">
      {children}
    </p>
  ) : null;

/** Months without days are asked at once; a known month only when it is being corrected. */
export function BaseDaysForm({
  employeeId,
  months,
  onSaved,
}: {
  employeeId: string;
  months: readonly MonthDays[];
  onSaved?: () => void;
}) {
  const id = useId();
  const { pending, error, setError, save } = useSave();
  const missing = months.filter(({ baseDays }) => baseDays === null);
  const correcting = missing.length === 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    const rows = (correcting ? months : missing).map(({ month, baseDays }) => ({
      month,
      baseDays,
      value: text(month),
    }));
    if (rows.some(({ value }) => !value)) return setError("支払基礎日数を入力してください");
    const changed = rows.filter(({ baseDays, value }) => Number(value) !== baseDays);
    if (!changed.length) return onSaved?.();
    save(
      () =>
        saveAssessmentDaysAction(
          changed.map(({ month, value }) => ({
            employeeId,
            payMonth: month,
            days: Number(value),
            reason: text("reason"),
          })),
        ),
      "支払基礎日数を保存しました",
      onSaved,
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <fieldset className="flex flex-wrap items-end gap-3">
        <legend className="mb-1 font-bold">支払基礎日数</legend>
        {(correcting ? months : missing).map(({ month, baseDays, suggestedDays }) => (
          <FormField key={month} label={yearMonthLabel(month)} htmlFor={id + month}>
            <Input
              id={id + month}
              name={month}
              type="number"
              inputMode="decimal"
              min={0}
              max={31}
              step={0.5}
              className="w-24"
              defaultValue={baseDays ?? suggestedDays ?? ""}
            />
          </FormField>
        ))}
        {correcting && (
          <FormField label="訂正理由" htmlFor={id + "-reason"}>
            <Input id={id + "-reason"} name="reason" maxLength={500} />
          </FormField>
        )}
        <Button type="submit" disabled={pending}>
          日数を保存する
        </Button>
      </fieldset>
      <Problem>{error}</Problem>
    </form>
  );
}

export function AssessmentCorrection({
  employeeId,
  year,
  months,
}: {
  employeeId: string;
  year: number;
  months: readonly MonthDays[];
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(8);
  const { pending, error, save } = useSave();
  if (!open)
    return (
      <Button size="sm" variant="ghost" className="-ml-3" onClick={() => setOpen(true)}>
        訂正する
      </Button>
    );
  return (
    <div className="space-y-4 rounded-lg border border-border p-3">
      {months.length > 0 && (
        <BaseDaysForm employeeId={employeeId} months={months} onSaved={() => setOpen(false)} />
      )}
      <div className="flex flex-wrap items-end gap-3">
        <FormField label="随時改定予定の申出" htmlFor={id}>
          <Select
            id={id}
            className="w-40"
            value={month}
            onChange={(event) => setMonth(Number(event.currentTarget.value))}
          >
            <option value={8}>8 月</option>
            <option value={9}>9 月</option>
          </Select>
        </FormField>
        <Button
          disabled={pending}
          onClick={() =>
            save(() => saveRevisionNoticeAction({ employeeId, year, month }), "提出不要にしました")
          }
        >
          提出不要にする
        </Button>
      </div>
      <Problem>{error}</Problem>
      <Button size="sm" variant="ghost" className="-ml-3" onClick={() => setOpen(false)}>
        閉じる
      </Button>
    </div>
  );
}

export function CancelNotice({ employeeId, year }: { employeeId: string; year: number }) {
  const { pending, error, save } = useSave();
  return (
    <>
      <Button
        size="sm"
        disabled={pending}
        onClick={() =>
          save(
            () => saveRevisionNoticeAction({ employeeId, year, month: null }),
            "提出の対象に戻しました",
          )
        }
      >
        申出を取り消す
      </Button>
      <Problem>{error}</Problem>
    </>
  );
}
