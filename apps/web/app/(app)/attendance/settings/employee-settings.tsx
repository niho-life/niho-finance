"use client";

import { useState } from "react";
import type { AttendanceMonth } from "@/components/attendance/month";
import { duration, weekdays } from "@/components/attendance/time";
import { useSave } from "@/components/attendance/use-save";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { saveTermsAction } from "../actions";
import { HoursFields, readHours } from "./fields";

export function EmployeeSettings({
  employeeId,
  terms,
  individual,
  recordsAttendance,
}: Pick<AttendanceMonth, "employeeId" | "terms" | "individual" | "recordsAttendance">) {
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
          {!recordsAttendance && <span className="block text-muted">記録対象外</span>}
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
                saveTermsAction(employeeId, {
                  ...(custom
                    ? readHours(form)
                    : { startMinutes: null, endMinutes: null, breakMinutes: null, weekdays: [] }),
                  recordsAttendance: form.has("recordsAttendance"),
                }),
              () => setOpen(false),
            );
          }}
        >
          <fieldset disabled={pending} className="grid min-w-0 gap-4">
            <Checkbox
              label="勤怠を記録する"
              name="recordsAttendance"
              defaultChecked={recordsAttendance}
              className="min-h-11"
            />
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
