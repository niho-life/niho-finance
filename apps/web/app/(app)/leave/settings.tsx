"use client";
import { useId, useState } from "react";
import { dateParts, lastDayOfMonth } from "@niho-finance/ledger";
import { FormField, Select } from "@/components/ui/form";
import { HoursFields } from "../attendance/settings/fields";
import { Editor } from "./editor";
import type { LeaveData } from "./data";

export function LeaveSettings({ data }: { data: LeaveData }) {
  const id = useId();
  const [common, setCommon] = useState(!!data.monthDay);
  const [month, setMonth] = useState(Number(data.monthDay?.slice(0, 2) ?? 4));
  const [day, setDay] = useState(Number(data.monthDay?.slice(3) ?? 1));
  const last = dateParts(lastDayOfMonth(2000, month)).day;
  const { settings } = data;
  return (
    <Editor kind="settings" label="休暇の設定" submit="設定を保存する">
      <FormField htmlFor={id} label="付与日">
        <Select
          id={id}
          className="min-h-11"
          name="mode"
          value={common ? "common" : "hire"}
          onChange={(e) => setCommon(e.currentTarget.value === "common")}
        >
          <option value="hire">入社日ごと</option>
          <option value="common">全員同じ日</option>
        </Select>
      </FormField>
      {common && (
        <div className="grid grid-cols-2 gap-3">
          <FormField label="月" htmlFor={id + "month"}>
            <Select
              id={id + "month"}
              className="min-h-11"
              name="month"
              value={month}
              onChange={(e) => {
                const value = Number(e.currentTarget.value);
                setMonth(value);
                setDay(Math.min(day, dateParts(lastDayOfMonth(2000, value)).day));
              }}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}月
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="日" htmlFor={id + "day"}>
            <Select
              id={id + "day"}
              className="min-h-11"
              name="day"
              value={day}
              onChange={(e) => setDay(Number(e.currentTarget.value))}
            >
              {Array.from({ length: last }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}日
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      )}
      {!data.attendanceEnabled && (
        <>
          <h3 className="font-bold">所定労働</h3>
          <HoursFields
            hours={{
              ...settings,
              startMinutes: settings.workStartMinutes,
              endMinutes: settings.workEndMinutes,
            }}
          />
        </>
      )}
    </Editor>
  );
}
