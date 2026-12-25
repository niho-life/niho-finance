import { parseIdList, READING_IDS_MAX } from "./documents/reading-wait";

/*
 * 続けて記録 (05 §1.3): `/record?type=expense&document=<id>&queue=<rest>` records one document and
 * goes on. The next one is opened through `?queue=` without `document`, where the page skips what
 * is already recorded — the page of a document never redirects itself away while it is in use.
 */

export const RECORD_QUEUE_MAX = READING_IDS_MAX;

/** The ids of `?queue=`: well-formed, without repeats or `current`, at most 20. */
export function parseRecordQueue(value: string, current?: string | null): string[] {
  return parseIdList(value, Number.POSITIVE_INFINITY)
    .filter((id) => id !== current)
    .slice(0, RECORD_QUEUE_MAX);
}

function recordUrl(context: string, values: Record<string, string>): string {
  const params = new URLSearchParams(context);
  params.set("type", "expense");
  for (const [key, value] of Object.entries(values)) params.set(key, value);
  return `/record?${params.toString()}`;
}

/** The record screen of `document`, followed by `rest`. `context` keeps `actionReturn` / `from`. */
export function recordDocumentHref(document: string, rest: readonly string[], context = "") {
  return recordUrl(context, { document, queue: rest.join(",") });
}

/** Where to go after this document (recorded or あとで), or `null` when it is the last. */
export function nextRecordHref(rest: readonly string[], context = ""): string | null {
  return rest.length ? recordUrl(context, { queue: rest.join(",") }) : null;
}

/** 「確認して記録」 after depositing `ids`: a single one opens without a queue. */
export function depositedRecordHref(ids: readonly string[]): string {
  const [first = "", ...rest] = ids;
  return rest.length
    ? recordDocumentHref(first, rest.slice(0, RECORD_QUEUE_MAX))
    : recordUrl("", { document: first });
}
