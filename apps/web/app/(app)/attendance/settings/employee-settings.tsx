"use client";

import { InfoButton } from "@/components/ui/info-button";
import { useState } from "react";
import type { AttendanceMonth } from "@/components/attendance/month";
import { duration, weekdays, readHours } from "@/components/attendance/time";
import { useSave } from "@/components/attendance/use-save";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { saveTermsAction } from "../actions";
import { HoursFields } from "./fields";

export function EmployeeSettings({
  employeeId,
  terms,
  individual,
  recordsAttendance,
  leaveOnly = false,
  payroll = true,
}: Pick<AttendanceMonth, "employeeId" | "terms" | "individual" | "recordsAttendance"> & {
  leaveOnly?: boolean;
  payroll?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(individual);
  const { save, pending, error } = useSave();
  const days =
    terms.weekdays.join(",") === "1,2,3,4,5"
      ? "平日"
      : terms.weekdays.map((day) => weekdays[day]).join("・");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <p className="num text-sm">
          {days} {duration(terms.startMinutes)} – {duration(terms.endMinutes)}・休憩{" "}
          {terms.breakMinutes} 分
          {!leaveOnly && terms.overtimeExempt && <span className="block">管理監督者</span>}
          {!leaveOnly && !recordsAttendance && <span className="block text-muted">記録対象外</span>}
        </p>
        <Button
          className="min-h-11"
          onClick={() => {
            setCustom(individual);
            setOpen(true);
          }}
        >
          変更する
        </Button>
      </div>
      <Sheet
        title="個人の設定"
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            save(
              () =>
                saveTermsAction(
                  employeeId,
                  {
                    ...(custom
                      ? readHours(form)
                      : { startMinutes: null, endMinutes: null, breakMinutes: null, weekdays: [] }),
                    overtimeExempt: form.has("overtimeExempt"),
                    recordsAttendance: form.has("recordsAttendance"),
                  },
                  leaveOnly,
                ),
              () => setOpen(false),
            );
          }}
        >
          <fieldset
            disabled={pending}
            className="grid min-w-0 gap-4 [&_[data-info-trigger]]:size-11"
          >
            {!leaveOnly && (
              <>
                <Checkbox
                  label="勤怠を記録する"
                  name="recordsAttendance"
                  defaultChecked={recordsAttendance}
                  className="min-h-11"
                />
                <div className="flex items-center gap-2">
                  <Checkbox
                    name="overtimeExempt"
                    label="管理監督者"
                    className="min-h-11"
                    defaultChecked={terms.overtimeExempt}
                  />
                  <InfoButton label="管理監督者">
                    {payroll && "給与には総労働時間と深夜の時間を反映します。"}
                    時間外と休日の実績は勤怠に残ります。
                  </InfoButton>
                </div>
              </>
            )}
            <div className="flex gap-4">
              {["会社と同じ", "個別"].map((label, i) => (
                <label key={label} className="flex min-h-11 cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="terms"
                    checked={custom === (i === 1)}
                    onChange={() => setCustom(i === 1)}
                  />
                  {label}
                </label>
              ))}
            </div>
            {custom && <HoursFields hours={terms} />}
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
      </Sheet>
    </>
  );
}
