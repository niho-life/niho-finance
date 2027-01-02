const WINDOW_MS = 60_000;

/** Counts per caller within a fixed window, in this process (the API runs as one instance at most). */
export class RateLimit {
  readonly #limit: number;
  #counts = new Map<string, number>();
  #windowStart = 0;

  constructor(
    limit: number,
    private readonly windowMs = WINDOW_MS,
  ) {
    this.#limit = limit;
  }

  /** Seconds to wait when the limit is reached, otherwise `null`. */
  retryAfter(key: string, now: Date): number | null {
    const elapsed = now.getTime() - this.#windowStart;
    if (elapsed < 0 || elapsed >= this.windowMs) {
      this.#counts = new Map();
      this.#windowStart = now.getTime();
      return null;
    }
    if ((this.#counts.get(key) ?? 0) < this.#limit) return null;
    return Math.ceil((this.windowMs - elapsed) / 1000);
  }

  add(key: string): void {
    this.#counts.set(key, (this.#counts.get(key) ?? 0) + 1);
  }

  /** Release a reservation only in the window in which it was made. */
  remove(key: string, at: Date): void {
    const elapsed = at.getTime() - this.#windowStart;
    if (elapsed < 0 || elapsed >= this.windowMs) return;
    const count = this.#counts.get(key) ?? 0;
    if (count <= 1) this.#counts.delete(key);
    else this.#counts.set(key, count - 1);
  }
}
