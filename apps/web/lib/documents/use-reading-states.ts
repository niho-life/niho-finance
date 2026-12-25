"use client";

import { useEffect, useState } from "react";
import { fetchReadingSummaries, pollReadings, type ReadingSummary } from "./reading-wait";

interface State {
  summaries: ReadonlyMap<string, ReadingSummary>;
  /** The ids (joined) whose wait ran out. */
  timedOut: string | null;
}

/** The reading of `ids` while any is being read; stops when the component goes away. */
export function useReadingStates(ids: readonly string[]) {
  const key = ids.join(",");
  const [state, setState] = useState<State>({ summaries: new Map(), timedOut: null });

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void pollReadings({
      ids: key.split(","),
      load: fetchReadingSummaries,
      signal: controller.signal,
      isVisible: () => document.visibilityState === "visible",
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      onUpdate: (summaries) =>
        setState((current) => ({
          timedOut: current.timedOut,
          summaries: new Map([
            ...current.summaries,
            ...summaries.map((summary) => [summary.id, summary] as const),
          ]),
        })),
    }).then((outcome) => {
      if (outcome === "timeout") setState((current) => ({ ...current, timedOut: key }));
    });
    return () => controller.abort();
  }, [key]);

  return { summaries: state.summaries, timedOut: key !== "" && state.timedOut === key };
}
