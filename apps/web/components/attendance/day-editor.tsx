"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { saveDayAction } from "@/app/(app)/attendance/actions";
import { requestCorrectionAction } from "@/app/me/attendance/actions";
import { dayLabels, leaveLabels, endsNextDay, inputTime, localTime, shortDate } from "./time";
import type { AttendanceDay, AttendanceMonth } from "./month";
import { useSave } from "./use-save";

type Break = { id: number; start: string; end: string };
function initialBreaks(row: AttendanceDay, terms: AttendanceMonth["terms"]): Break[] {
  if (!row.source && terms.breakMinutes) {
    return [{ id: 0, start: "12:00", end: inputTime((720 + terms.breakMinutes) % 1440) }];
  }
  return row.day.breaks.map((item, id) => ({
    id,
    start: localTime(item.start),
    end: item.end ? localTime(item.end) : "",
  }));
}

export function DayEditor({
  row,
  terms,
  employeeId,
  paidLeave,
  approvalSkipped,
  active,
  onClose,
  initialReason,
}: {
  row: AttendanceDay;
  /** 今日の勤務中。退勤と、最後の休憩の終わりは空のまま保存できる。 */
  active: boolean;
  terms: AttendanceMonth["terms"];
  employeeId?: string;
  paidLeave?: boolean;
  approvalSkipped?: boolean;
  onClose: () => void;
  initialReason?: string;
}) {
  const prefix = useId();
  const { save, pending, error } = useSave();
  const [leave, setLeave] = useState(row.day.leave ?? "");
  const [noWork, setNoWork] = useState(!!row.source && !row.day.start && !row.day.leaveMinutes);
  const [start, setStart] = useState(
    row.day.start ? localTime(row.day.start) : inputTime(terms.startMinutes),
  );
  const [end, setEnd] = useState(
    row.day.end ? localTime(row.day.end) : active ? "" : inputTime(terms.endMinutes),
  );
  const [breaks, setBreaks] = useState(() => initialBreaks(row, terms));
  const open = active && !end;
  const label = employeeId ? "保存する" : approvalSkipped ? "記録する" : "申請する";
  const title = shortDate(row.workDate) + "の修正";
  return (
    <Sheet
      open
      title={title}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          save(
            () =>
              employeeId
                ? saveDayAction(employeeId, row.workDate, row.revision, form)
                : requestCorrectionAction(row.workDate, row.revision, form),
            onClose,
          );
        }}
      >
        <Checkbox
          label="勤務なし"
          name="noWork"
          className="min-h-11"
          checked={noWork}
          onChange={(event) => setNoWork(event.target.checked)}
          disabled={pending || !!row.day.leaveMinutes}
        />
        {row.day.leaveMinutes ? (
          <span>有給休暇・{row.day.leaveMinutes / 60} 時間</span>
        ) : (
          <FormField
            label={noWork ? "休暇・欠勤" : "半日休暇"}
            htmlFor={prefix + "leave"}
            required={noWork}
          >
            <Select
              key={String(noWork)}
              name="leave"
              id={prefix + "leave"}
              className="min-h-11"
              disabled={pending}
              required={noWork}
              defaultValue={row.day.leave ?? ""}
              onChange={(e) => setLeave(e.currentTarget.value)}
            >
              <option value="">{noWork ? "選択" : "なし"}</option>
              {Object.entries(leaveLabels)
                .filter(
                  ([key]) =>
                    !paidLeave ||
                    (key !== "special_leave" && key !== "compensatory_leave") ||
                    key === row.day.leave,
                )
                .filter(([key]) => noWork || key === "half_paid_leave")
                .map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
            </Select>
          </FormField>
        )}
        {paidLeave && employeeId && noWork && leave === "absence" && (
          <FormField label="出勤率の算定" htmlFor={prefix + "credit"}>
            <Select id={prefix + "credit"} name="credit" defaultValue={row.attendanceCredit ?? ""}>
              <option value="">通常</option>
              <option value="injury">業務上の傷病</option>
              <option value="shutdown">会社都合の休業</option>
            </Select>
          </FormField>
        )}
        {employeeId && (
          <FormField label="日の区分" htmlFor={prefix + "type"}>
            <Select
              name="dayType"
              id={prefix + "type"}
              className="min-h-11"
              disabled={pending}
              defaultValue={row.override ?? ""}
            >
              <option value="">所定どおり</option>
              {Object.entries(dayLabels).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        <fieldset
          disabled={noWork || pending}
          className={noWork ? "hidden" : "grid min-w-0 gap-3 disabled:opacity-60"}
        >
          <div className="grid grid-cols-2 gap-3">
            <FormField label="出勤" htmlFor={prefix + "start"} required>
              <Input
                className="min-h-11 min-w-0"
                type="time"
                required
                id={prefix + "start"}
                name="start"
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
            </FormField>
            <FormField
              label="退勤"
              htmlFor={prefix + "end"}
              required={!active}
              help={endsNextDay(start, end) ? "翌 " + end.replace(/^0/, "") : undefined}
            >
              <Input
                className="min-h-11 min-w-0"
                type="time"
                required={!active}
                id={prefix + "end"}
                name="end"
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </FormField>
          </div>
          {breaks.map((item, index) => (
            <div
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2"
              key={item.id}
            >
              <FormField label="休憩開始" htmlFor={prefix + "from" + item.id} required>
                <Input
                  className="min-h-11 min-w-0 px-1"
                  type="time"
                  id={prefix + "from" + item.id}
                  name="breakStart"
                  defaultValue={item.start}
                  required
                />
              </FormField>
              <FormField
                label="休憩終了"
                htmlFor={prefix + "to" + item.id}
                required={!open || index < breaks.length - 1}
              >
                <Input
                  className="min-h-11 min-w-0 px-1"
                  type="time"
                  id={prefix + "to" + item.id}
                  name="breakEnd"
                  defaultValue={item.end}
                  required={!open || index < breaks.length - 1}
                />
              </FormField>
              <Button
                aria-label={`${index + 1}件目の休憩を外す`}
                variant="ghost"
                className="size-11 px-1"
                onClick={() => setBreaks(breaks.filter((other) => other.id !== item.id))}
              >
                外す
              </Button>
            </div>
          ))}
          <Button
            className="min-h-11"
            onClick={() =>
              setBreaks([...breaks, { id: (breaks.at(-1)?.id ?? -1) + 1, start: "", end: "" }])
            }
          >
            休憩を足す
          </Button>
        </fieldset>
        <FormField label="修正の理由" htmlFor={prefix + "reason"} required>
          <Textarea
            id={prefix + "reason"}
            name="reason"
            defaultValue={initialReason}
            required
            maxLength={500}
            disabled={pending}
          />
        </FormField>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <Button type="submit" className="min-h-11" variant="primary" disabled={pending}>
          {pending ? "保存中" : label}
        </Button>
      </form>
    </Sheet>
  );
}
