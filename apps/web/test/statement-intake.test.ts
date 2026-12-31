import type { CalendarDate } from "@niho-finance/ledger";
import { expect, it } from "vitest";
import { intakeOrder, retryRows } from "../app/(app)/imports/_lib/intake";
import type { StatementIntakeView } from "../app/(app)/imports/_lib/types";

function row(
  status: StatementIntakeView["inspection"]["status"],
  from: CalendarDate | "" = "",
  saved = false,
): StatementIntakeView {
  return {
    inspection: {
      recognized: true,
      empty: false,
      section: 0,
      sectionCount: 1,
      status,
      wallet: null,
      candidates: [],
      accountLabel: null,
      accountProblem: null,
      period: from ? { from, to: from } : null,
      rowCount: 1,
      reason: null,
      imported: null,
    },
    outcome: saved ? { batchId: "batch", importedCount: 1, duplicateCount: 0 } : null,
  };
}

it("orders by the start date, leaving undated files last and preserving ties", () => {
  const later = row("ready", "2026-03-01");
  const earlier = row("review", "2026-01-01");
  const tied = row("wallet", "2026-01-01");
  const missing = row("wallet");
  const rows = [missing, later, earlier, tied];
  expect(intakeOrder(rows)).toEqual([earlier, tied, later, missing]);
  expect(rows[0]).toBe(missing);
});

it("retries only the rows that wait for the owner, oldest first", () => {
  const later = row("wallet", "2026-02-01");
  const earlier = row("review", "2026-01-01");
  const settled = [row("duplicate"), row("unreadable"), row("ready", "", true)];
  expect(retryRows([later, ...settled, earlier])).toEqual([earlier, later]);
  expect(retryRows(settled)).toEqual([]);
});
