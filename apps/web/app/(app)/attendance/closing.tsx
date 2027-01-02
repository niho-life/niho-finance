"use client";

import { isCalendarDate, addDays, type CalendarDate } from "@niho-finance/ledger";
import { parseYearMonth, shiftYearMonth, type YearMonth } from "@niho-finance/payroll";
import Link from "next/link";
import { workforce } from "@/features/destinations";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useSave } from "@/components/attendance/use-save";
import { fieldText, shortDate } from "@/components/attendance/time";
import { Summary } from "@/components/attendance/summary";
import type { ClosingRow } from "@/components/attendance/month";
import { closeAction, reopenAction } from "./actions";

type Candidate = Pick<
  ClosingRow,
  | "id"
  | "name"
  | "version"
  | "summary"
  | "reasons"
  | "warnings"
  | "imported"
  | "confirmed"
  | "period"
  | "prior"
>;
function replaces(row: Candidate) {
  return row.imported && !row.confirmed;
}

/** The problems start with the date they are about. */
function problemText(text: string) {
  return text.replace(/^\d{4}-\d{2}-\d{2}/, (date) => shortDate(date as CalendarDate));
}

export function groupReasons(reasons: string[]) {
  const groups = new Map<string, { text: string; dates: Set<CalendarDate> }>();
  for (const reason of reasons) {
    const date = reason.slice(0, 10);
    const dated = isCalendarDate(date) && reason[10] === " ";
    const key = dated ? reason.slice(11) : reason;
    const group = groups.get(key) ?? { text: reason, dates: new Set<CalendarDate>() };
    if (dated) group.dates.add(date);
    groups.set(key, group);
  }
  return Array.from(groups, ([kind, { text, dates }]) => {
    const date = [...dates].sort()[0];
    const label = kind === "勤務の記録がありません" ? "未記録" : kind;
    return { date, text: dates.size > 1 ? `${label} ${dates.size} 日` : problemText(text) };
  });
}

export function ConfirmedPay({
  row,
  canOpen,
}: {
  row: Pick<ClosingRow, "payMonth">;
  canOpen: boolean;
}) {
  return (
    <p className="text-sm">
      支給が確定済みです。差額は次回の支給で訂正します
      {canOpen && (
        <Link
          className="block underline"
          href={`${workforce.payroll}/runs/new?month=${shiftYearMonth(parseYearMonth(row.payMonth), 1)}`}
        >
          次回の支給を開く
        </Link>
      )}
    </p>
  );
}

function Review({
  rows,
  month,
  payroll,
  onClose,
}: {
  rows: Candidate[];
  month: YearMonth;
  payroll: boolean;
  onClose: () => void;
}) {
  const { save, pending, error } = useSave();
  const [chosen, setChosen] = useState(
    () => new Set(rows.filter((r) => !r.reasons.length && !replaces(r)).map((r) => r.id)),
  );
  const selected = rows.filter((r) => !r.reasons.length && chosen.has(r.id));
  return (
    <Sheet
      open
      wide
      title="勤怠の締め"
      onClose={() => {
        if (!pending) onClose();
      }}
      footer={
        <Button
          variant="primary"
          disabled={pending || !selected.length}
          className="min-h-11"
          onClick={() =>
            save(
              () =>
                closeAction(
                  month,
                  selected.map((row) => ({
                    id: row.id,
                    version: row.version,
                    replace: replaces(row),
                  })),
                ),
              onClose,
            )
          }
        >
          {selected.length} 人の勤怠を締める
        </Button>
      }
    >
      {payroll && rows.some((r) => r.confirmed) && (
        <p className="mb-3 font-bold">確定した支給には反映しません</p>
      )}
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <li key={row.id} className="grid min-w-0 gap-2 py-3 text-sm">
            {(row.reasons.length > 0 || replaces(row)) && (
              <p className="break-all font-bold">{row.name}</p>
            )}
            {!row.reasons.length && (
              <Checkbox
                label={replaces(row) ? "取り込んだ集計を置き換える" : row.name}
                className="min-h-11 break-all font-bold"
                checked={chosen.has(row.id)}
                disabled={pending}
                onChange={(event) => {
                  const next = new Set(chosen);
                  if (event.target.checked) next.add(row.id);
                  else next.delete(row.id);
                  setChosen(next);
                }}
              />
            )}
            <Summary summary={row.summary} />
            {groupReasons(row.reasons).map(({ text: reason, date: first }) => {
              if (reason === "承認待ちの休暇申請があります")
                return (
                  <Link
                    key={reason}
                    className="flex min-h-11 items-center text-danger underline"
                    href="/leave/requests"
                  >
                    {reason}
                  </Link>
                );
              const prior = reason === "前の月に未締めの勤務記録があります" ? row.prior : null;
              const date = prior?.date ?? first;
              return prior || (date && date >= row.period.start && date <= row.period.end) ? (
                <Link
                  key={reason}
                  className="flex min-h-11 items-center text-danger underline"
                  href={`/attendance/${row.id}?month=${prior?.month ?? month}#day-${date}`}
                >
                  {prior && shortDate(prior.date) + " "}
                  {reason}
                </Link>
              ) : (
                <p key={reason} className="text-danger">
                  {reason}
                </p>
              );
            })}
            {row.warnings.map((warning) => (
              <p className="text-muted" key={warning}>
                {problemText(warning)}
              </p>
            ))}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </Sheet>
  );
}

export function ClosingButton({
  rows,
  month,
  today,
  payroll,
}: {
  rows: Candidate[];
  month: YearMonth;
  today: CalendarDate;
  payroll: boolean;
}) {
  const [open, setOpen] = useState(false);
  const end = rows.map((r) => r.period.end).sort()[0];
  if (!end) return null;
  const early = end >= today;
  return (
    <div className="grid gap-1">
      <Button variant="primary" className="min-h-11" disabled={early} onClick={() => setOpen(true)}>
        勤怠を締める
      </Button>
      {early && (
        <span className="text-center text-xs text-muted">{shortDate(addDays(end, 1))}から</span>
      )}
      {open && (
        <Review payroll={payroll} rows={rows} month={month} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

export function ReopenButton({ month, id, name }: { month: YearMonth; id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const { save, pending, error } = useSave();
  return (
    <>
      <Button className="relative min-h-11 px-2" onClick={() => setOpen(true)}>
        締めを解除
      </Button>
      <Sheet
        title="締めの解除"
        description={name}
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      >
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const reason = fieldText(new FormData(event.currentTarget).get("reason")).trim();
            save(
              () => reopenAction(month, id, reason),
              () => setOpen(false),
            );
          }}
        >
          <FormField label="解除の理由" htmlFor="reopen-reason" required>
            <Textarea
              id="reopen-reason"
              name="reason"
              required
              maxLength={500}
              disabled={pending}
            />
          </FormField>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <Button type="submit" className="min-h-11" variant="primary" disabled={pending}>
            締めを解除する
          </Button>
        </form>
      </Sheet>
    </>
  );
}
