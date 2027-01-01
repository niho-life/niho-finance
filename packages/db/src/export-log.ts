import type { CalendarDate } from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";

export const EXPORT_AUDIT_ACTION = "export.download";

export interface ExportLogInput {
  /** `trial-balance` … `freee` / `yayoi` / `beancount` / `documents` / `backup`. */
  kind: string;
  /** `csv` / `pdf` / `zip` / `beancount`. */
  format: string;
  fiscalYearNo?: number | null;
  from?: CalendarDate | null;
  to?: CalendarDate | null;
  segment?: string | null;
  encoding?: string | null;
  filters?: { query: string | null; includeInactive: boolean };
}

export async function recordExport(
  db: Db,
  input: ExportLogInput,
  options: { actor: string },
): Promise<void> {
  await appendAuditLog(db, {
    actor: options.actor,
    action: EXPORT_AUDIT_ACTION,
    entity: "export",
    after: {
      kind: input.kind,
      format: input.format,
      fiscalYearNo: input.fiscalYearNo ?? null,
      from: input.from ?? null,
      to: input.to ?? null,
      segment: input.segment ?? null,
      encoding: input.encoding ?? null,
      ...(input.filters ? { filters: input.filters } : {}),
    },
  });
}
