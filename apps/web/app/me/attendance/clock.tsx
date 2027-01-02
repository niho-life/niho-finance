"use client";

import type { loadPunchClock } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import type { PunchKind } from "@niho-finance/payroll";
import { Button } from "@/components/ui/button";
import { clockLabel, punchLabels, shortDate, timeLabel } from "@/components/attendance/time";
import { useSave } from "@/components/attendance/use-save";
import { punchAction } from "./actions";

const order: PunchKind[] = ["clock_out", "break_start", "break_end", "clock_in"];

export function Clock({
  clock,
  today,
}: {
  clock: Awaited<ReturnType<typeof loadPunchClock>>;
  today: CalendarDate;
}) {
  const { save, pending, error } = useSave();
  const buttons = order.filter((kind) => clock.next.includes(kind));
  return (
    <section className="grid gap-3 border-b border-border pb-5" aria-label="今日の勤務">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1" aria-live="polite">
        <span className="font-bold">{shortDate(today, true)}</span>
        <span className="num text-sm">
          {clock.recordsAttendance ? clockLabel(clock) : "記録対象外"}
        </span>
      </p>
      {buttons.map((kind, index) => (
        <Button
          key={kind}
          variant={index === 0 ? "primary" : "secondary"}
          className="min-h-14 w-full text-base"
          disabled={pending}
          onClick={() =>
            save(
              () => punchAction(kind),
              (time) => `${timeLabel(time)} に${punchLabels[kind]}を記録しました`,
            )
          }
        >
          {kind === "clock_in" && clock.previousOpen ? "今日の出勤を記録" : punchLabels[kind]}
        </Button>
      ))}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
