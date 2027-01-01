import { z } from "zod";
import {
  AUDIT_ENTITIES,
  AUDIT_OPERATIONS,
  type AuditOperation,
  type CalendarDate,
  isCalendarDate,
} from "@niho-finance/ledger";
function firstValue(value: unknown): unknown {
  return Array.isArray(value) ? (value as unknown[])[0] : value;
}

/** URL parameters are typed by hand: anything unexpected falls back to the default, never an error. */
export function lenient<T>(schema: z.ZodType<T>, fallback: T) {
  return z.preprocess(firstValue, schema).catch(fallback);
}

export const filterDate = lenient<CalendarDate | null>(z.string().refine(isCalendarDate), null);
export const filterId = lenient<string | null>(z.string().trim().min(1).max(64), null);
export const filterPage = lenient(z.coerce.number().int().min(1).max(100_000), 1);

/** `/settings/audit-log?entity&from&to&page` (11 §8). */
export const auditLogFilterSchema = z.object({
  entity: lenient<(typeof AUDIT_ENTITIES)[number] | null>(z.enum(AUDIT_ENTITIES), null),
  actor: lenient<string | null>(z.string().trim().min(1).max(200), null),
  operation: lenient<AuditOperation | null>(z.enum(AUDIT_OPERATIONS), null),
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  from: filterDate,
  to: filterDate,
  page: filterPage,
});
export type AuditLogFilter = z.output<typeof auditLogFilterSchema>;
