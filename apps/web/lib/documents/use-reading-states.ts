"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { fetchReadingSummaries, pollReadings, type ReadingSummary } from "./reading-wait";

interface State {
  summaries: ReadonlyMap<string, ReadingSummary>;
  /** The ids (joined) whose wait ran out. */
  timedOut: string | null;
}

/** The reading of `ids` while any is being read; stops when the component goes away. */
export function useReadingStates(
  ids: readonly string[],
  path?: string,
  onReading?: (summary: ReadingSummary) => void,
) {
  const notify = useEffectEvent((summaries: ReadingSummary[]) => {
    if (onReading) summaries.forEach(onReading);
  });
  const key = ids.join(",");
  const [state, setState] = useState<State>({ summaries: new Map(), timedOut: null });

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void pollReadings({
      ids: key.split(","),
      load: (ids, signal) => fetchReadingSummaries(ids, signal, path),
      signal: controller.signal,
      isVisible: () => document.visibilityState === "visible",
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      onUpdate: (summaries) => {
        notify(summaries);
        setState((current) => ({
          timedOut: current.timedOut,
          summaries: new Map([
            ...current.summaries,
            ...summaries.map((summary) => [summary.id, summary] as const),
          ]),
        }));
      },
    }).then((outcome) => {
      if (!controller.signal.aborted && outcome === "timeout")
        setState((current) => ({ ...current, timedOut: key }));
    });
    return () => controller.abort();
  }, [key, path]);

  return { summaries: state.summaries, timedOut: key !== "" && state.timedOut === key };
}
