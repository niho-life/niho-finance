"use client";

import { InfoButton } from "@/components/ui/info-button";
import { useId } from "react";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { fieldText, inputTime, timeMinutes, weekdays } from "@/components/attendance/time";

type Hours = { startMinutes: number; endMinutes: number; breakMinutes: number; weekdays: number[] };

export function readHours(form: FormData) {
  const selected = form.getAll("weekday").map(Number);
  return {
    startMinutes: timeMinutes(fieldText(form.get("start"))),
    endMinutes: timeMinutes(fieldText(form.get("end"))),
    breakMinutes: Number(form.get("break")),
    weekdays: selected,
  };
}

export function HoursFields({ hours }: { hours: Hours }) {
  const id = useId();
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="始業" htmlFor={id + "start"} required>
          <Input
            className="min-h-11 min-w-0"
            name="start"
            id={id + "start"}
            type="time"
            defaultValue={inputTime(hours.startMinutes)}
            required
          />
        </FormField>
        <FormField label="終業" htmlFor={id + "end"} required>
          <Input
            className="min-h-11 min-w-0"
            name="end"
            id={id + "end"}
            type="time"
            defaultValue={inputTime(hours.endMinutes)}
            required
          />
        </FormField>
      </div>
      <FormField label="休憩（分）" htmlFor={id + "break"} required>
        <Input
          className="min-h-11"
          name="break"
          id={id + "break"}
          type="number"
          min={0}
          max={1439}
          defaultValue={hours.breakMinutes}
          required
        />
      </FormField>
      <fieldset>
        <legend className="text-xs font-bold text-muted">所定の曜日</legend>
        <div className="flex flex-wrap gap-1">
          {weekdays.map((day, i) => (
            <Checkbox
              className="min-h-11 min-w-11 justify-center"
              key={day}
              name="weekday"
              value={i}
              label={day}
              defaultChecked={hours.weekdays.includes(i)}
            />
          ))}
        </div>
      </fieldset>
    </>
  );
}

export function WeekdaySelect({
  name,
  label,
  value,
}: {
  name: string;
  label: string;
  value: number;
}) {
  const id = useId();
  return (
    <FormField
      label={label}
      htmlFor={id}
      info={
        name === "legalHoliday" ? (
          <InfoButton label={label}>休日労働を判定する週の休日です。</InfoButton>
        ) : undefined
      }
    >
      <Select className="min-h-11" id={id} name={name} defaultValue={value}>
        {weekdays.map((day, i) => (
          <option key={day} value={i}>
            {day}曜日
          </option>
        ))}
      </Select>
    </FormField>
  );
}
