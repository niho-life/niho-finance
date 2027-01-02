import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BodySaver,
  IDLE_MS,
  LONGEST_MS,
  RETRY_MS,
  TOUCH_MS,
  type SaveResult,
} from "@/lib/library/body-saver";

function setup(send?: (seq: number, body: string) => Promise<SaveResult>) {
  const page = { text: "" };
  const states: string[] = [];
  const sent: [number, string][] = [];
  const touch = vi.fn(() => Promise.resolve());
  const saver = new BodySaver<string>(3, {
    read: () => page.text,
    send: (seq, body) => {
      sent.push([seq, body]);
      return send ? send(seq, body) : Promise.resolve({ outcome: "saved", seq: seq + 1 });
    },
    touch,
    onState: (state) => states.push(state),
  });
  const write = (text: string) => {
    page.text = text;
    saver.change();
  };
  return { saver, write, states, sent, touch };
}

describe("BodySaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("手が止まって 1 秒で、最後の中身だけを送る", async () => {
    const { write, sent, states } = setup();
    write("あ");
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    write("あい");
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([[3, "あい"]]);
    expect(states.at(-1)).toBe("saved");
  });

  it("書き続けていても 10 秒ごとに送り、番号を進める", async () => {
    const { write, sent } = setup();
    for (let at = 0; at < LONGEST_MS * 2 + IDLE_MS; at += 500) {
      write(`${at}`);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent.map(([seq]) => seq)).toEqual(sent.map((_, index) => 3 + index));
  });

  it("送っているあいだに書いた物は、終わってから送る", async () => {
    let finish: (result: SaveResult) => void = () => undefined;
    const { write, sent, states, saver } = setup(
      () => new Promise<SaveResult>((resolve) => (finish = resolve)),
    );
    write("1");
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    write("2");
    await vi.advanceTimersByTimeAsync(IDLE_MS * 3);
    expect(sent).toEqual([[3, "1"]]);
    finish({ outcome: "saved", seq: 4 });
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(sent).toEqual([
      [3, "1"],
      [4, "2"],
    ]);
    expect(states).not.toContain("saved");
    expect(saver.pending).toBe(true);
    finish({ outcome: "saved", seq: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("saved");
    expect(saver.pending).toBe(false);
  });

  it("通信が切れたら残しておき、つながったら送る", async () => {
    let online = false;
    const { write, states, saver } = setup((seq) =>
      online ? Promise.resolve({ outcome: "saved", seq: seq + 1 }) : Promise.reject(new Error("x")),
    );
    write("1");
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(states.at(-1)).toBe("failed");
    expect(saver.pending).toBe(true);
    write("2");
    expect(states.at(-1)).toBe("failed");
    online = true;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(states.at(-1)).toBe("saved");
  });

  it("引き継がれたら止め、もう送らない", async () => {
    const { write, sent, states, saver } = setup(() => Promise.resolve({ outcome: "lost" }));
    write("1");
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    write("2");
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
    expect(sent).toHaveLength(1);
    expect(states.at(-1)).toBe("lost");
    expect(saver.pending).toBe(false);
    expect(await saver.flush()).toBe(false);
  });

  it("断られた理由を出し、直せば残る", async () => {
    const messages: (string | null)[] = [];
    let text = "大きい";
    const saver = new BodySaver<string>(1, {
      read: () => text,
      send: (seq, body) =>
        Promise.resolve(
          body === "大きい"
            ? { outcome: "refused", message: "文書が大きすぎます" }
            : { outcome: "saved", seq: seq + 1 },
        ),
      touch: () => Promise.resolve(),
      onState: (_state, message) => messages.push(message),
    });
    saver.change();
    expect(await saver.flush()).toBe(false);
    expect(messages.at(-1)).toBe("文書が大きすぎます");
    text = "短い";
    saver.change();
    expect(await saver.flush()).toBe(true);
    expect(messages.at(-1)).toBeNull();
    saver.dispose();
  });

  it("終えるときは待たずに全部送る", async () => {
    const { write, sent, saver } = setup();
    write("1");
    expect(await saver.flush()).toBe(true);
    expect(sent).toEqual([[3, "1"]]);
  });

  it("触っているあいだだけ、編集中の印を延ばす", async () => {
    const { saver, touch } = setup();
    await vi.advanceTimersByTimeAsync(TOUCH_MS);
    expect(touch).not.toHaveBeenCalled();
    saver.use();
    await vi.advanceTimersByTimeAsync(TOUCH_MS * 2);
    expect(touch).toHaveBeenCalledTimes(1);
    saver.dispose();
  });
});
