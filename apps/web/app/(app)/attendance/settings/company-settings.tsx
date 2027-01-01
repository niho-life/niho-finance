"use client";

import type { WorkSettings } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { InfoButton } from "@/components/ui/info-button";
import { useId, useState } from "react";
import { fieldText, readHours } from "@/components/attendance/time";
import { useSave } from "@/components/attendance/use-save";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { saveSettingsAction } from "../actions";
import { HoursFields, WeekdaySelect } from "./fields";

function limitMinutes(value: FormDataEntryValue | null, original?: number) {
  const hours = Number(value);
  if (original !== undefined && hours === original / 60) return original;
  return Number.isInteger(hours * 2) ? hours * 60 : NaN;
}

export function CompanySettings({
  settings,
  holidays,
  offset,
  payroll = true,
}: {
  offset: number;
  payroll?: boolean;
  settings: WorkSettings;
  holidays: { date: CalendarDate; name: string }[];
}) {
  const id = useId();
  const [special, setSpecial] = useState(settings.overtimeSpecialClause);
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
              weeklyLimitMinutes: Number(form.get("weekly")) as 2400 | 2640,
              attendancePayMonthOffset: !payroll
                ? settings.attendancePayMonthOffset
                : form.get("offset") === ""
                  ? null
                  : Number(form.get("offset")),
              overtimeStartMonth: Number(form.get("startMonth")),
              overtimeSpecialClause: form.has("special"),
              overtimeMonthlyLimitMinutes: limitMinutes(
                form.get("monthlyLimit"),
                settings.overtimeMonthlyLimitMinutes,
              ),
              overtimeYearlyLimitMinutes: limitMinutes(
                form.get("yearlyLimit"),
                settings.overtimeYearlyLimitMinutes,
              ),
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
      <fieldset disabled={pending} className="grid min-w-0 gap-4 [&_[data-info-trigger]]:size-11">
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
        {payroll && (
          <FormField label="支給月" htmlFor={id + "offset"}>
            <Select
              className="min-h-11"
              name="offset"
              id={id + "offset"}
              defaultValue={settings.attendancePayMonthOffset ?? ""}
            >
              <option value="">自動（{offset === 0 ? "当月" : "翌月"}）</option>
              <option value="0">当月</option>
              <option value="1">翌月</option>
              <option value="2">翌々月</option>
            </Select>
          </FormField>
        )}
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
        <FormField
          label="週の法定労働時間"
          htmlFor={id + "weekly"}
          info={
            <InfoButton label="週の法定労働時間">
              週の時間外を判定する基準です。44時間は特例の対象事業場で選びます。
            </InfoButton>
          }
        >
          <Select
            name="weekly"
            id={id + "weekly"}
            className="min-h-11"
            defaultValue={settings.weeklyLimitMinutes}
          >
            <option value="2400">40時間</option>
            <option value="2640">44時間の特例</option>
          </Select>
        </FormField>
        <h2 className="font-bold">残業の上限</h2>
        <FormField
          label="起算月"
          htmlFor={id + "startMonth"}
          info={<InfoButton label="起算月">年の時間外を数え始める月です。</InfoButton>}
        >
          <Select
            name="startMonth"
            id={id + "startMonth"}
            className="min-h-11"
            defaultValue={settings.overtimeStartMonth}
          >
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}月
              </option>
            ))}
          </Select>
        </FormField>
        <div className="flex items-center gap-2">
          <Checkbox
            label="特別条項"
            name="special"
            className="min-h-11"
            checked={special}
            onChange={(event) => setSpecial(event.target.checked)}
          />
          <InfoButton label="特別条項">
            特別条項付きの36協定がある場合に選びます。月45時間を超えた回数も確認します。
          </InfoButton>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ["monthlyLimit", "月", settings.overtimeMonthlyLimitMinutes, special ? 5999 : 2700],
              ["yearlyLimit", "年", settings.overtimeYearlyLimitMinutes, special ? 43200 : 21600],
            ] as const
          ).map(([key, label, value, max]) => (
            <FormField
              key={key}
              label={label + "の上限（時間）"}
              htmlFor={id + key}
              required
              help={"上限 " + Math.floor(max / 30) / 2 + " 時間"}
            >
              <Input
                type="number"
                name={key}
                id={id + key}
                defaultValue={value === undefined ? undefined : value / 60}
                className="min-h-11 min-w-0"
                min={value && value < 30 ? value / 60 : 0.5}
                step={value && value % 30 ? "any" : 0.5}
                onInput={(event) => {
                  const input = event.currentTarget;
                  input.setCustomValidity(
                    Number.isNaN(limitMinutes(input.value, value))
                      ? "0.5 時間単位で入力してください"
                      : "",
                  );
                }}
                max={max / 60}
                required
              />
            </FormField>
          ))}
        </div>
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
