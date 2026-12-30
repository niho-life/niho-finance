"use client";

import type { ExpenseScheduleInput } from "@niho-finance/db";
import { getTaxCategory, type RecurringMonth } from "@niho-finance/ledger";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatYenDisplay } from "@/lib/format";
import { attachExpenseScheduleAction } from "../actions";

export function ExpenseScheduleFields({
  date,
  tax,
  value,
  onChange,
}: {
  date: string;
  tax: string;
  value: ExpenseScheduleInput | undefined;
  onChange: (value: ExpenseScheduleInput | undefined) => void;
}) {
  const id = useId();
  const taxable = getTaxCategory(tax)?.kind === "taxable";
  return (
    <div className="min-w-0 space-y-2">
      <Checkbox
        className="max-md:min-h-11"
        label="期間で按分する"
        checked={!!value}
        onChange={(event) =>
          onChange(
            event.currentTarget.checked
              ? { startMonth: date.slice(0, 7) as RecurringMonth, months: 12 }
              : undefined,
          )
        }
      />
      {value && (
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          <FormField label="開始月" htmlFor={id + "-start"}>
            <Input
              id={id + "-start"}
              type="month"
              className="min-w-0 max-w-full max-md:min-h-11"
              min={date.slice(0, 7)}
              value={value.startMonth}
              onChange={(event) =>
                onChange({ ...value, startMonth: event.currentTarget.value as RecurringMonth })
              }
            />
          </FormField>
          <FormField label="月数" htmlFor={id + "-months"}>
            <Input
              id={id + "-months"}
              className="min-w-0 max-w-full max-md:min-h-11"
              type="number"
              min={2}
              max={120}
              value={value.months || ""}
              onChange={(event) =>
                onChange({ ...value, months: Number(event.currentTarget.value) })
              }
            />
          </FormField>
          {taxable && (
            <FormField label="消費税の計上時期" htmlFor={id + "-tax"} className="sm:col-span-2">
              <Select
                className="min-w-0 max-w-full max-md:min-h-11"
                id={id + "-tax"}
                value={value.taxTiming ?? "monthly"}
                onChange={(event) =>
                  onChange({
                    ...value,
                    taxTiming:
                      event.currentTarget.value === "at_payment" ? "at_payment" : "monthly",
                  })
                }
              >
                <option value="monthly">毎月（利用料・賃料）</option>
                <option value="at_payment">支払時（礼金・加盟金）</option>
              </Select>
            </FormField>
          )}
        </div>
      )}
    </div>
  );
}

export function AttachExpenseSchedule({
  entryId,
  date,
  lines,
}: {
  entryId: string;
  date: string;
  lines: { lineNo: number; accountName: string; amount: bigint; taxCategoryCode: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<number, ExpenseScheduleInput | undefined>>({
    [lines[0]!.lineNo]: { startMonth: date.slice(0, 7) as RecurringMonth, months: 12 },
  });
  const selected = lines.flatMap(({ lineNo }) => {
    const schedule = values[lineNo];
    return schedule ? [{ lineNo, schedule }] : [];
  });
  return (
    <>
      <Button
        size="sm"
        className="max-md:min-h-11"
        onClick={() => {
          setOpen(true);
          setError(null);
        }}
      >
        期間で按分する
      </Button>
      <ConfirmDialog
        open={open}
        title="期間按分"
        confirmLabel="訂正して登録"
        buttonClassName="max-md:min-h-11"
        confirmDisabled={!selected.length}
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          startTransition(async () => {
            const result = await attachExpenseScheduleAction(entryId, selected);
            if (!result.ok) return setError(result.error);
            setOpen(false);
            router.replace("/entries/" + result.data.id);
          });
        }}
      >
        <ul className="divide-y divide-border">
          {lines.map((line) => (
            <li key={line.lineNo} className="min-w-0 py-2 break-words">
              <strong>
                {line.accountName} {formatYenDisplay(line.amount)} 円
              </strong>
              <ExpenseScheduleFields
                date={date}
                tax={line.taxCategoryCode}
                value={values[line.lineNo]}
                onChange={(schedule) =>
                  setValues((current) => ({ ...current, [line.lineNo]: schedule }))
                }
              />
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    </>
  );
}
