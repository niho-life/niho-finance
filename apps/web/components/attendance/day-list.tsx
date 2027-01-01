"use client";

import type { CalendarDate } from "@niho-finance/ledger";
import type { DayProblem } from "@niho-finance/payroll";
import Link from "next/link";
import { useState } from "react";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { DayEditor } from "./day-editor";
import { returnedCorrection } from "./month";
import type { Detail, AttendanceDay, AttendanceMonth } from "./month";
import { dayLabels, leaveLabels, duration, shortDate, timeLabel } from "./time";

const problems: Record<DayProblem, string> = {
  missing_clock_out: "退勤なし",
  missing_break_end: "休憩終了なし",
  insufficient_break: "休憩が足りません",
  overlap: "時刻の重複",
  over_24_hours: "24時間超",
  future: "未来の時刻",
  leave_with_work: "勤務と休暇の重複",
};
const columns = { columns: "1fr 1.4fr 1fr 1.6fr", mobileColumns: "minmax(0,1fr) minmax(0,1.4fr)" };

function working({ workDate, day }: AttendanceDay, today: CalendarDate) {
  return today === workDate && !!day.start && !day.end;
}

export function DayList({
  days,
  details,
  today,
  terms,
  employeeId,
  paidLeave,
  approvalSkipped,
  initialEdit,
}: {
  days: AttendanceDay[];
  details: Detail[];
  today: CalendarDate;
  terms: AttendanceMonth["terms"];
  employeeId?: string;
  paidLeave?: boolean;
  approvalSkipped?: boolean;
  initialEdit?: { row: AttendanceDay; reason: string };
}) {
  const [selected, setSelected] = useState<typeof initialEdit>(initialEdit);
  return (
    <>
      <Table label="日別の勤務">
        <TableHead {...columns}>
          <Th>日付</Th>
          <Th>出勤・退勤</Th>
          <Th align="right">労働・休憩</Th>
          <Th>状態</Th>
        </TableHead>
        {days.map((row) => {
          const { workDate, day, minutes, source } = row;
          const detail = details.find((d) => d.date === workDate);
          const pending = row.corrections.find((item) => item.status === "pending");
          const returned = !employeeId && returnedCorrection(row);
          const correction = pending || returned;
          const href = correction && `/me/attendance/corrections/${correction.id}`;
          const active = working(row, today);
          // 本人は退勤してから申請する。会社は誤った出勤をその場で直せる。
          const editable = row.editable && (!active || !!employeeId) && (!href || !!employeeId);
          const carry = row.type === "workday" && !day.start && !!detail?.workedMinutes;
          const missing = !carry && !source && row.scheduled && workDate < today;
          const quiet =
            !source && !missing && !correction && !row.override && !detail?.workedMinutes;
          const date = shortDate(workDate, true);
          const trigger =
            "flex min-h-11 items-center text-left font-bold after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary";
          const status = active
            ? [day.breaks.at(-1)?.end === null ? "休憩中" : "勤務中"]
            : row.problems.map((item) => problems[item]);
          if (returned) status.push("差戻し");
          if (missing) status.push("未記録");
          if (carry) status.push("前日から続く勤務だけです");
          if (day.leaveMinutes) status.push("有給休暇・" + day.leaveMinutes / 60 + " 時間");
          if (day.leave)
            status.push(leaveLabels[day.leave] + (day.specialLeavePaid === false ? "・無給" : ""));
          else if (!carry && source && !day.start && !day.leaveMinutes) status.push("勤務なし");
          if (row.override) status.push("振替・" + dayLabels[row.override]);
          if (pending && !source && row.scheduled && workDate === today) status.push("未出勤");
          return (
            <TableRow
              id={"day-" + workDate}
              key={workDate}
              {...columns}
              muted={quiet}
              className="relative min-h-11"
            >
              <Td>
                {href && !employeeId ? (
                  <Link href={href} className={trigger}>
                    {date}
                  </Link>
                ) : editable ? (
                  <button
                    type="button"
                    aria-label={date + (employeeId ? "の勤務を修正する" : "の修正を申請する")}
                    onClick={() => setSelected({ row, reason: "" })}
                    className={trigger}
                  >
                    {date}
                  </button>
                ) : (
                  <span className="flex min-h-11 items-center font-bold">{date}</span>
                )}
              </Td>
              {quiet ? (
                <Td className="text-muted max-md:text-right">
                  {row.scheduled ? "未出勤" : "休み"}
                  {editable && (
                    <span className="block text-xs underline">
                      {employeeId ? "修正する" : "修正を申請する"}
                    </span>
                  )}
                </Td>
              ) : (
                <>
                  <Td
                    sm={day.start ? undefined : "hide"}
                    className="num whitespace-normal text-right md:text-left"
                  >
                    {day.start && (
                      <>
                        {timeLabel(day.start, workDate)} – {timeLabel(day.end, workDate)}
                      </>
                    )}
                  </Td>
                  <Td
                    align="right"
                    sm={minutes || detail?.workedMinutes ? undefined : "hide"}
                    className="max-md:order-last max-md:col-start-2 md:pr-3"
                  >
                    {(minutes || !!detail?.workedMinutes) && (
                      <>
                        {duration(detail?.workedMinutes ?? 0)}
                        <span className="ml-2 text-xs text-muted md:ml-0 md:block">
                          {minutes && "休憩 " + duration(minutes.break)}
                        </span>
                      </>
                    )}
                  </Td>
                  <Td className={`text-sm md:text-left ${day.start ? "" : "text-right"}`}>
                    {status.join("・")}
                    {row.integrationName && (
                      <span className="block text-xs text-muted">{row.integrationName}</span>
                    )}
                    {detail && (
                      <span className="block text-xs text-muted">
                        {(
                          [
                            ["法定内", detail.withinMinutes],
                            ["時間外", detail.overtimeMinutes],
                            ["法定休日", detail.holidayMinutes],
                            ["深夜", detail.nightMinutes],
                            ["遅刻早退", detail.latenessMinutes],
                          ] as const
                        )
                          .filter(([, value]) => value > 0)
                          .map(([label, value]) => label + " " + duration(value))
                          .join("・")}
                      </span>
                    )}
                    {editable && (
                      <span className="block text-xs underline">
                        {employeeId ? "修正する" : "修正を申請する"}
                      </span>
                    )}
                    {href &&
                      (employeeId ? (
                        <Link
                          className="relative inline-flex min-h-11 min-w-11 items-center underline"
                          href={href}
                        >
                          申請中
                        </Link>
                      ) : (
                        pending && <span className="block">申請中</span>
                      ))}
                  </Td>
                </>
              )}
            </TableRow>
          );
        })}
      </Table>
      {selected && (
        <DayEditor
          row={selected.row}
          initialReason={selected.reason}
          active={working(selected.row, today)}
          terms={terms}
          employeeId={employeeId}
          paidLeave={paidLeave}
          approvalSkipped={approvalSkipped}
          onClose={() => setSelected(undefined)}
        />
      )}
    </>
  );
}
