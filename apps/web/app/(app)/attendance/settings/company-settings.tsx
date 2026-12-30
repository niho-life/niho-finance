"use client";

import type { WorkSettings } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { useId, useState } from "react";
import { fieldText } from "@/components/attendance/time";
import { useSave } from "@/components/attendance/use-save";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { saveSettingsAction } from "../actions";
import { HoursFields, readHours, WeekdaySelect } from "./fields";

export function CompanySettings({
  settings,
  holidays,
}: {
  settings: WorkSettings;
  holidays: { date: CalendarDate; name: string }[];
}) {
  const id = useId();
  const [rows, setRows] = useState<{ id: number; date: string; name: string }[]>(
    holidays.map((item, index) => ({ ...item, id: index })),
  );
  const { save, pending, error } = useSave();
  return (
    <form
      className="grid max-w-xl gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        save(() => {
          const hours = readHours(form);
          const names = form.getAll("name");
          return saveSettingsAction(
            {
              wageClosingDay: Number(form.get("closing")),
              workStartMinutes: hours.startMinutes,
              workEndMinutes: hours.endMinutes,
              breakMinutes: hours.breakMinutes,
              weekdays: hours.weekdays,
              legalHoliday: Number(form.get("legalHoliday")),
              weekStart: Number(form.get("weekStart")),
              publicHolidaysOff: form.has("publicHolidaysOff"),
            },
            form.getAll("date").map((date, index) => ({
              date: date as CalendarDate,
              name: fieldText(names[index]),
            })),
          );
        });
      }}
    >
      <fieldset disabled={pending} className="grid min-w-0 gap-4">
        <FormField label="賃金の締め日" htmlFor={id + "closing"}>
          <Select
            className="min-h-11"
            id={id + "closing"}
            name="closing"
            defaultValue={settings.wageClosingDay}
          >
            {Array.from({ length: 28 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}日
              </option>
            ))}
            <option value="31">月末</option>
          </Select>
        </FormField>
        <HoursFields
          hours={{
            ...settings,
            startMinutes: settings.workStartMinutes,
            endMinutes: settings.workEndMinutes,
          }}
        />
        <div className="grid grid-cols-2 gap-3">
          <WeekdaySelect name="legalHoliday" label="法定休日" value={settings.legalHoliday} />
          <WeekdaySelect name="weekStart" label="週の始まり" value={settings.weekStart} />
        </div>
        <Checkbox
          className="min-h-11"
          label="国民の祝日を休みにする"
          name="publicHolidaysOff"
          defaultChecked={settings.publicHolidaysOff}
        />
        <h2 className="font-bold">会社の休日</h2>
        {rows.map((row, index) => (
          <div
            className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"
            key={row.id}
          >
            <FormField
              className="max-sm:col-span-2"
              label="日付"
              htmlFor={id + "date" + row.id}
              required
            >
              <Input
                className="min-h-11 min-w-0"
                id={id + "date" + row.id}
                type="date"
                name="date"
                defaultValue={row.date}
                required
              />
            </FormField>
            <FormField label="名前" htmlFor={id + "name" + row.id} required>
              <Input
                className="min-h-11"
                id={id + "name" + row.id}
                name="name"
                defaultValue={row.name}
                required
              />
            </FormField>
            <Button
              variant="ghost"
              className="size-11 px-1"
              aria-label={`${index + 1}件目の休日を外す`}
              onClick={() => setRows(rows.filter((item) => item.id !== row.id))}
            >
              外す
            </Button>
          </div>
        ))}
        <Button
          className="min-h-11"
          onClick={() =>
            setRows([...rows, { id: (rows.at(-1)?.id ?? -1) + 1, date: "", name: "" }])
          }
        >
          休日を足す
        </Button>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" className="min-h-11" disabled={pending}>
        {pending ? "保存中" : "保存する"}
      </Button>
    </form>
  );
}
