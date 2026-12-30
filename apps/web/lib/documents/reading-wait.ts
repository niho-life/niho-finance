/*
 * Waiting for the reading of a document (20-reader §10.5), on the browser side: the answer of
 * `GET /api/documents/readings` and the polling. No React and no server imports.
 */

/** 読み取り中 / 読み取り済み / 手で入力. */
export type ReadingWaitState = "reading" | "ready" | "manual";

export interface ReadingSummary {
  id: string;
  state: ReadingWaitState;
  date: string | null;
  /** Yen as decimal text. */
  amount: string | null;
  partnerName: string | null;
  registrationNumber?: string | null;
  rates?: { rate: number; amount: string }[];
  /** `false`: already recorded (or not one to record as an expense). */
  recordable: boolean;
  /** Nothing uses the photo yet: it can still be cancelled (13 §4.2). */
  staged: boolean;
}

export interface ReadingSummariesResponse {
  documents: ReadingSummary[];
}

export const READING_IDS_MAX = 20;
export const POLL_INTERVAL_MS = 1_500;
export const POLL_LIMIT_MS = 60_000;
const REQUEST_LIMIT_MS = 10_000;

export const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** `a,b,c` → the well-formed ids without repeats, at most `max`. */
export function parseIdList(value: string | null | undefined, max = READING_IDS_MAX): string[] {
  const ids = (value ?? "").split(",").filter((id) => DOCUMENT_ID_PATTERN.test(id));
  return [...new Set(ids)].slice(0, max);
}

export async function fetchReadingSummaries(
  ids: readonly string[],
  signal: AbortSignal,
  path = "/api/documents/readings",
): Promise<ReadingSummary[]> {
  const chunks: ReadingSummary[] = [];
  for (let start = 0; start < ids.length; start += READING_IDS_MAX) {
    const chunk = ids.slice(start, start + READING_IDS_MAX);
    const response = await fetch(`${path}?ids=${chunk.join(",")}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw new Error(`readings ${response.status}`);
    chunks.push(...((await response.json()) as ReadingSummariesResponse).documents);
  }
  return chunks;
}

/**
 * Asks until no document of `ids` is being read: one request after the other, only while the screen
 * is visible, for `POLL_LIMIT_MS` of visible time. A document the server does not return is 手で入力.
 */
export async function pollReadings(options: {
  ids: readonly string[];
  load: (ids: readonly string[], signal: AbortSignal) => Promise<ReadingSummary[]>;
  onUpdate: (summaries: ReadingSummary[]) => void;
  signal: AbortSignal;
  isVisible: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}): Promise<"done" | "timeout" | "aborted"> {
  const { ids, load, onUpdate, signal, isVisible, sleep, now } = options;
  let waited = 0;
  while (!signal.aborted) {
    if (!isVisible()) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    const startedAt = now();
    const request = new AbortController();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort);
    const timer = setTimeout(abort, REQUEST_LIMIT_MS);
    try {
      const summaries = await load(ids, request.signal);
      if (signal.aborted) break;
      const byId = new Map(summaries.map((summary) => [summary.id, summary]));
      const all = ids.map(
        (id): ReadingSummary =>
          byId.get(id) ?? {
            id,
            state: "manual",
            date: null,
            amount: null,
            partnerName: null,
            recordable: false,
            staged: false,
          },
      );
      onUpdate(all);
      if (all.every((summary) => summary.state !== "reading")) return "done";
    } catch {
      // Try again: the form stays usable meanwhile.
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    waited += Math.min(now() - startedAt, REQUEST_LIMIT_MS);
    if (waited >= POLL_LIMIT_MS) return "timeout";
    const sleptAt = now();
    await sleep(POLL_INTERVAL_MS);
    // A suspended screen must not use up the time.
    waited += Math.min(now() - sleptAt, POLL_INTERVAL_MS);
  }
  return "aborted";
}
