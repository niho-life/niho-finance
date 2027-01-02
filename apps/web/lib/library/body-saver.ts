/**
 * Saves a document or a sheet while it is written (40-library §9.3). It knows nothing of React or of
 * the network, so that the timing can be tested.
 */

export type SaveState = "saved" | "saving" | "failed" | "lost";

export type SaveResult =
  | { outcome: "saved"; seq: number }
  /** Someone else took over the editing, or the document is gone: nothing more can be saved. */
  | { outcome: "lost" }
  /** The server could not keep the content, e.g. because it is too large. */
  | { outcome: "refused"; message: string };

export const IDLE_MS = 1_000;
export const LONGEST_MS = 10_000;
export const RETRY_MS = 10_000;
export const TOUCH_MS = 45_000;

const OFFLINE = "通信できません。つながったら保存します";

export class BodySaver<Body> {
  private dirty = false;
  private since = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sending: Promise<boolean> | null = null;
  private used = false;
  private state: SaveState = "saved";
  private readonly touching: ReturnType<typeof setInterval>;

  constructor(
    private seq: number,
    private readonly options: {
      read: () => Body;
      send: (seq: number, body: Body) => Promise<SaveResult>;
      /** Keeps the editing mark alive while the person is there but changes nothing. */
      touch: () => Promise<unknown>;
      onState: (state: SaveState, message: string | null) => void;
    },
  ) {
    this.touching = setInterval(() => {
      if (!this.used || this.state === "lost") return;
      this.used = false;
      options.touch().catch(() => undefined);
    }, TOUCH_MS);
  }

  /** True while something written here has not reached the server. */
  get pending() {
    return this.state !== "lost" && (this.dirty || this.sending !== null);
  }

  /** The person moved or typed: the editing mark is worth keeping. */
  use() {
    this.used = true;
  }

  change() {
    if (this.state === "lost") return;
    if (!this.dirty) {
      this.dirty = true;
      this.since = Date.now();
    }
    if (this.state !== "failed") this.show("saving");
    this.schedule();
  }

  /** Sends everything now. False when it could not. */
  async flush(): Promise<boolean> {
    while (this.dirty || this.sending) if (!(await this.send())) return false;
    return this.state !== "lost";
  }

  dispose() {
    clearTimeout(this.timer);
    clearInterval(this.touching);
  }

  private show(state: SaveState, message: string | null = null) {
    this.state = state;
    this.options.onState(state, message);
  }

  private schedule() {
    clearTimeout(this.timer);
    const left = Math.max(0, this.since + LONGEST_MS - Date.now());
    this.timer = setTimeout(() => void this.send(), Math.min(IDLE_MS, left));
  }

  private send(): Promise<boolean> {
    this.sending ??= this.sendOnce().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  private async sendOnce(): Promise<boolean> {
    clearTimeout(this.timer);
    if (!this.dirty) return true;
    this.dirty = false;
    this.used = false;
    let result: SaveResult | null;
    try {
      result = await this.options.send(this.seq, this.options.read());
    } catch {
      result = null;
    }
    if (result?.outcome === "saved") {
      this.seq = result.seq;
      if (!this.dirty) this.show("saved");
      else {
        this.show("saving");
        this.schedule();
      }
      return true;
    }
    if (result?.outcome === "lost") {
      clearTimeout(this.timer);
      this.dirty = false;
      this.show("lost");
      return false;
    }
    if (!this.dirty) {
      this.dirty = true;
      this.since = Date.now();
    }
    this.show("failed", result ? result.message : OFFLINE);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.send(), RETRY_MS);
    return false;
  }
}
