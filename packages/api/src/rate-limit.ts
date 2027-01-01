const WINDOW_MS = 60_000;

/** Counts per caller within a minute, in this process (the API runs as one instance at most). */
export class RateLimit {
  readonly #limit: number;
  #counts = new Map<string, number>();
  #windowStart = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Seconds to wait when the limit is reached, otherwise `null`. */
  retryAfter(key: string, now: Date): number | null {
    const elapsed = now.getTime() - this.#windowStart;
    if (elapsed < 0 || elapsed >= WINDOW_MS) {
      this.#counts = new Map();
      this.#windowStart = now.getTime();
      return null;
    }
    if ((this.#counts.get(key) ?? 0) < this.#limit) return null;
    return Math.ceil((WINDOW_MS - elapsed) / 1000);
  }

  add(key: string): void {
    this.#counts.set(key, (this.#counts.get(key) ?? 0) + 1);
  }
}
