import type { CalendarDate } from "@niho-finance/ledger";
export interface ReopenResult {
  /** A stale undo leaves the current settlement in place. */
  skippedCount?: number;
  /** The lines back to pending (both lines of a transfer pair). */
  reopenedIds: string[];
  /** The reversal that cancelled the entry; `null` when nothing was voided. */
  reversal: { id: string; no: number; entryDate: CalendarDate } | null;
}
