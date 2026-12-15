"use client";

import type { listEmployeeAbsences } from "@niho-finance/db";
import { ABSENCE_KINDS, ABSENCE_LABELS, type AbsenceKind } from "@niho-finance/payroll";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { saveAbsenceAction } from "./actions";

type Absence = Awaited<ReturnType<typeof listEmployeeAbsences>>[number];

export function AbsenceEditor({
  employeeId,
  maternityOnly,
  absence,
  revisionDueOn,
}: {
  employeeId: string;
  maternityOnly: boolean;
  absence?: Absence;
  revisionDueOn?: string;
}) {
  const key = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AbsenceKind>(absence?.kind ?? "maternity");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const label = absence ? "休業を編集" : "休業を記録";
  const dates = [
    ["startsOn", "開始日", absence?.from, true],
    ["plannedThrough", "終了予定日", absence?.plannedThrough, true],
    ["endedOn", "実際の終了日", absence?.endedOn, false],
  ] as const;
  return (
    <>
      <Button size="sm" variant={absence ? "secondary" : "primary"} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            startTransition(async () => {
              const result = await saveAbsenceAction(employeeId, absence?.id ?? null, data);
              if (!result.ok) setError(result.error);
              else {
                setError("");
                setOpen(false);
              }
            });
          }}
        >
          <FormField label="種類" htmlFor={`${key}-kind`} required>
            <Select
              id={`${key}-kind`}
              value={kind}
              name="kind"
              onChange={(event) => {
                const next = ABSENCE_KINDS.find((value) => value === event.currentTarget.value);
                if (next) setKind(next);
              }}
            >
              {(absence
                ? [absence.kind]
                : maternityOnly
                  ? (["maternity"] as const)
                  : ABSENCE_KINDS
              ).map((type) => (
                <option key={type} value={type}>
                  {ABSENCE_LABELS[type]}
                </option>
              ))}
            </Select>
          </FormField>
          {dates.map(([name, field, value, required]) => (
            <FormField key={name} label={field} htmlFor={`${key}-${name}`} required={required}>
              <Input
                id={`${key}-${name}`}
                type="date"
                name={name}
                defaultValue={value ?? ""}
                required={required}
                readOnly={name === "startsOn" && !!absence}
              />
            </FormField>
          ))}
          {kind === "maternity" ? (
            <>
              <FormField label="出産予定日" htmlFor={`${key}-planned`}>
                <Input
                  id={`${key}-planned`}
                  type="date"
                  name="birthDueOn"
                  defaultValue={absence?.birthDueOn ?? ""}
                />
              </FormField>
              <FormField label="出産日" htmlFor={`${key}-delivered`}>
                <Input
                  id={`${key}-delivered`}
                  type="date"
                  name="birthOn"
                  defaultValue={absence?.birthOn ?? ""}
                />
              </FormField>
            </>
          ) : null}
          {kind === "childcare" ? (
            <FormField label="期間中の就業日" htmlFor={`${key}-worked`} help="日付をカンマで区切る">
              <Input
                id={`${key}-worked`}
                name="workedOn"
                defaultValue={absence?.workedOn.join(", ") ?? ""}
                maxLength={340}
              />
            </FormField>
          ) : null}
          {absence?.endedOn && kind !== "caregiving" ? (
            <FormField label="報酬月額変更届の期限" htmlFor={`${key}-revision`}>
              <Input
                id={`${key}-revision`}
                type="date"
                name="revisionDueOn"
                defaultValue={revisionDueOn ?? ""}
              />
            </FormField>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={pending}>
              保存
            </Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}
