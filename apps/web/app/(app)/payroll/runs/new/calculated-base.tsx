import { formatYen } from "@niho-finance/ledger";
import type { RunItemResultView } from "../../_lib/views";

export function CalculatedBase({
  value,
  result,
}: {
  value: string;
  result: RunItemResultView | null;
}) {
  // `value` is from when the screen opened: the rate may have changed since.
  const amount = result?.calculatedBase ?? (value ? formatYen(BigInt(value)) : null);
  return (
    <details className="text-sm">
      <summary className="num cursor-pointer text-right underline underline-offset-4">
        {amount ?? "計算中"}
      </summary>
      {result?.attendanceNotes.length ? (
        <ul className="mt-2 space-y-1 text-muted">
          {result.attendanceNotes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : (
        <p>勤怠から計算しています</p>
      )}
    </details>
  );
}
