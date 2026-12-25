import type { DocumentReadingFailure } from "@niho-finance/db";
import type { ReaderErrorCode } from "@niho-finance/reader";
import { logEvent } from "@/lib/log";

/** Failures one document causes: its user retakes it or types the items in (20-reader §5.3). */
const DOCUMENT_CAUSES: ReadonlySet<ReaderErrorCode> = new Set([
  "unsupported_mime",
  "too_large",
  "refusal",
  "truncated",
]);

/** The reading service itself failed: the next documents fail too until the operator fixes it. */
export function isServiceFailure({ code }: DocumentReadingFailure): boolean {
  return !DOCUMENT_CAUSES.has(code);
}

/** The one log line of a failed reading: its kind only, never the message or the content. */
export function logReadingFailure(
  documentId: string,
  trigger: "manual" | "automatic",
  failure: DocumentReadingFailure,
): void {
  logEvent(isServiceFailure(failure) ? "ERROR" : "WARNING", "document.read_failed", {
    documentId,
    trigger,
    code: failure.code,
    httpStatus: failure.httpStatus,
  });
}
