import { leaveAmount } from "@niho-finance/payroll";
import { duration } from "./time";
import type { ClosingRow, Overtime } from "./month";
import { overtimeDetail } from "./month";

export function Metrics({ values, wide }: { values: [string, string][]; wide?: boolean }) {
  return (
    <dl
      className={`grid gap-x-3 gap-y-2 text-sm ${
        wide
          ? "grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]"
          : "grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))]"
      }`}
    >
      {values.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="num text-left">{value}</dd>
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
        ["有休", leaveAmount(summary.paidLeaveDays, summary.paidLeaveMinutes)],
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
      <h2 className="font-bold">残業の上限</h2>
      {row.limits.length > 0 && (
        <ul className="grid gap-1 text-sm text-danger">
          {row.limits.map((w) => (
            <li key={overtimeDetail(w)}>{overtimeDetail(w)}</li>
          ))}
        </ul>
      )}
      <Metrics
        values={[
          ["時間外", duration(row.overtimeMinutes)],
          ["法定休日込み", duration(row.combinedMinutes)],
          ["直近6か月平均", duration(Math.ceil(row.averageMinutes))],
          ["年の累計", duration(row.yearlyMinutes)],
          ["45時間超", row.monthsOver45 + " 回"],
        ]}
      />
    </section>
  );
}
