import type { StatementIntakeView } from "./types";
import type { ActionResult } from "@/lib/action-types";
const TEXT_TYPES: ReadonlySet<string> = new Set(["", "text/csv", "text/plain"]);
const SEND_FAILED =
  "送信できませんでした。ファイルの大きさ（10 MB まで）と通信を確かめて、もう一度試してください";

export function fileProblem(file: File, maxBytes: number): string | null {
  const byName = /\.(csv|txt)$/i.test(file.name);
  if (!byName || !TEXT_TYPES.has(file.type)) {
    return "CSV ファイル（.csv・.txt）を選んでください";
  }
  if (file.size === 0) return "ファイルが空です。別のファイルを選んでください";
  if (file.size > maxBytes) return "ファイルが大きすぎます（10 MB まで）";
  return null;
}

/** Calls a Server Action; a request that never got an answer becomes an owner-facing error. */
export async function send<T>(run: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await run();
  } catch {
    return { ok: false, error: SEND_FAILED, fieldErrors: {} };
  }
}

export function intakeOrder<T extends StatementIntakeView>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const first = a.inspection.period?.from;
    const second = b.inspection.period?.from;
    if (first === second) return 0;
    if (!first) return 1;
    if (!second) return -1;
    return first.localeCompare(second);
  });
}

/** The rows still waiting for the owner, oldest period first. */
export function retryRows<T extends StatementIntakeView>(rows: readonly T[]): T[] {
  return intakeOrder(
    rows.filter(
      ({ inspection, outcome }) =>
        !outcome && (inspection.status === "review" || inspection.status === "wallet"),
    ),
  );
}
