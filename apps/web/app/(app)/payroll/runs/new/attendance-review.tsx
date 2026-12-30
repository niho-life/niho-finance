import { useId } from "react";
import { FormField, Input, Select } from "@/components/ui/form";
import { attendanceClock, type AttendanceInput } from "@niho-finance/payroll";
import type { Preview } from "./attendance-import";

/** Every value that decides the pay, so that the columns can be checked against the source. */
function reviewLines(value: AttendanceInput, target: Preview["rows"][number]["target"]) {
  const days = (n: number) => (n < 0 ? "要確認" : `${n} 日`);
  const time = attendanceClock;
  return [
    ...(target
      ? [
          {
            label: "基本給の対象",
            value:
              target.targetDays === null ? time(target.targetMinutes) : days(target.targetDays),
          },
        ]
      : []),
    { label: "所定", value: value.scheduledDays ? days(value.scheduledDays) : "—" },
    { label: "出勤", value: days(value.attendedDays) },
    { label: "欠勤", value: days(value.absentDays) },
    { label: "有休", value: days(value.paidLeaveDays) },
    ...(value.paidLeaveMinutes
      ? [{ label: "有休（時間）", value: time(value.paidLeaveMinutes) }]
      : []),
    {
      label: "総労働時間",
      value: value.workedMinutes === null ? "—" : time(value.workedMinutes),
    },
    { label: "法定内残業", value: time(value.withinMinutes) },
    { label: "法定外残業", value: time(value.overtimeMinutes) },
    ...(value.over60Minutes ? [{ label: "うち 60 時間超", value: time(value.over60Minutes) }] : []),
    { label: "法定休日", value: time(value.holidayMinutes) },
    { label: "深夜", value: time(value.nightMinutes) },
    { label: "遅刻早退", value: time(value.latenessMinutes) },
    {
      label: "月平均所定",
      value: value.averageWorkMinutes ? time(value.averageWorkMinutes) : "—",
    },
  ];
}

export function AttendanceReview({
  preview,
  days,
  average,
  onDays,
  onAverage,
  choose,
  choices,
}: {
  preview: Preview;
  days: string;
  average: string;
  onDays: (value: string) => void;
  onAverage: (value: string) => void;
  choose: (i: number, value: string) => void;
  choices: Record<string, string>;
}) {
  const id = useId();
  const { needs, workdays } = preview;
  return (
    <div className="space-y-3">
      <h3 className="font-bold">確認</h3>
      <p className="text-sm">
        {preview.rows.length} 人 · 0 として扱う項目: {preview.zeroFields.join("・") || "なし"} ·
        読まない行 {preview.skipped}
      </p>
      {needs.scheduledDays && (
        <FormField
          label="所定労働日数"
          required
          htmlFor={`${id}-days`}
          help={`勤務曜日で数えた日数 · 前月 ${workdays.previous ?? "—"} 日 · 当月 ${workdays.current} 日`}
        >
          <Input
            id={`${id}-days`}
            type="number"
            min="0"
            max="31"
            step="0.5"
            value={days}
            onChange={(event) => onDays(event.currentTarget.value)}
            aria-describedby={`${id}-days-help`}
          />
        </FormField>
      )}
      {needs.averageWorkMinutes && (
        <FormField label="月平均所定労働時間" required htmlFor={`${id}-average`} help="例 160:00">
          <Input
            id={`${id}-average`}
            value={average}
            onChange={(event) => onAverage(event.currentTarget.value)}
            aria-describedby={`${id}-average-help`}
          />
        </FormField>
      )}
      {preview.warnings.map((warning) => (
        <p key={warning} className="text-sm">
          {warning}
        </p>
      ))}
      <ul className="divide-y divide-border rounded-card border border-border">
        {preview.rows.map(
          ({ i, name, employeeId, employeeName, attendance, target, errors, notices }) => (
            <li key={i} className="space-y-2 p-3 text-sm">
              <p className="break-all font-bold">
                {name || `見出しの下 ${i + 1} 行目`}
                {employeeName && employeeName !== name ? ` → ${employeeName}` : ""}
              </p>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                {reviewLines(attendance, target).map(({ label, value }) => (
                  <div className="flex flex-wrap justify-between gap-x-1" key={label}>
                    <dt className="text-muted">{label}</dt>
                    <dd className="num">{value}</dd>
                  </div>
                ))}
              </dl>
              {errors.map((error) => (
                <p className="text-danger" key={error}>
                  {error}
                </p>
              ))}
              {notices.map((notice) => (
                <p key={notice}>{notice}</p>
              ))}
              {name && (!employeeId || Object.hasOwn(choices, i)) && (
                <FormField label="台帳の従業員" htmlFor={`${id}-${i}`}>
                  <Select
                    id={`${id}-${i}`}
                    value={choices[i] ?? ""}
                    onChange={(event) => choose(i, event.currentTarget.value)}
                  >
                    <option value="">選択</option>
                    {preview.employees.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name} として取り込む
                      </option>
                    ))}
                  </Select>
                </FormField>
              )}
            </li>
          ),
        )}
      </ul>
    </div>
  );
}
