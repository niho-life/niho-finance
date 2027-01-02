import { formatYen } from "@niho-finance/ledger";
import { type WageSnapshot, attendanceClock, type AttendanceInput } from "@niho-finance/payroll";

export function attendanceLines(value?: AttendanceInput, wage?: WageSnapshot) {
  const unit = wage
    ? [
        {
          label: wage.payType === "hourly" ? "時給" : "日給",
          value: `${formatYen(wage.unitPay)} 円`,
        },
      ]
    : [];
  if (!value) return unit;
  const days = (n: number) => (n < 0 ? "要確認" : `${n} 日`);
  return [
    ...unit,
    { label: "出勤", value: days(value.attendedDays) },
    { label: "欠勤", value: days(value.absentDays) },
    { label: "有休", value: days(value.paidLeaveDays) },
    ...(value.paidLeaveMinutes
      ? [{ label: "有休（時間）", value: attendanceClock(value.paidLeaveMinutes) }]
      : []),
    {
      label: "総労働時間",
      value: value.workedMinutes === null ? "—" : attendanceClock(value.workedMinutes),
    },
    {
      label: "残業",
      value: attendanceClock(
        value.overtimeMinutes < 0 || value.withinMinutes < 0
          ? -1
          : value.overtimeMinutes + value.withinMinutes,
      ),
    },
    { label: "深夜", value: attendanceClock(value.nightMinutes) },
    { label: "法定休日", value: attendanceClock(value.holidayMinutes) },
  ];
}

export function AttendanceSummary({
  lines,
}: {
  lines?: ReturnType<typeof attendanceLines> | undefined;
}) {
  if (!lines) return null;
  return (
    <section>
      <h3 className="mb-1.5 text-sm font-bold">勤怠</h3>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        {lines.map(({ label, value }) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-2">
            <dt className="text-muted">{label}</dt>
            <dd className="num">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
