import { duration } from "./time";
import type { ClosingRow, Overtime } from "./month";
import { overtimeLabel } from "./month";

export function Metrics({ values }: { values: [string, string][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-3">
      {values.map(([label, value]) => (
        <div className="flex flex-wrap justify-between gap-x-1" key={label}>
          <dt className="text-muted">{label}</dt>
          <dd className="num">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Summary({ summary }: { summary: ClosingRow["summary"] }) {
  return (
    <Metrics
      values={[
        ["出勤", summary.attendedDays + " 日"],
        ["欠勤", summary.absentDays + " 日"],
        ["有休", summary.paidLeaveDays + " 日"],
        ["労働", duration(summary.workedMinutes)],
        ["法定内", duration(summary.withinMinutes)],
        ["時間外", duration(summary.overtimeMinutes)],
        ["法定休日", duration(summary.holidayMinutes)],
        ["深夜", duration(summary.nightMinutes)],
        ["遅刻早退", duration(summary.latenessMinutes)],
      ]}
    />
  );
}

export function OvertimeSummary({ row }: { row: Overtime }) {
  return (
    <section className="my-4 grid gap-2">
      <h2 className="font-bold">
        残業の上限 <span className="text-sm text-danger">{overtimeLabel(row.limits)}</span>
      </h2>
      <Metrics
        values={[
          ["時間外", duration(row.overtimeMinutes)],
          ["法定休日込み", duration(row.combinedMinutes)],
          ["直近6か月平均", duration(Math.round(row.averageMinutes))],
          ["年の累計", duration(row.yearlyMinutes)],
          ["45時間超", row.monthsOver45 + " 回"],
        ]}
      />
    </section>
  );
}
