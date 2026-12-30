import { describe, expect, it } from "vitest";
import { buildHandover, type HandoverFacts } from "../src/handover";

/** A company that moved in its 8th year and has brought nothing over yet. */
const MOVED: HandoverFacts = {
  founding: false,
  journal: null,
  hasOpening: false,
  trades: { balance: 0n, remaining: 0n },
  assets: { hasBalance: false, matched: true },
  preBook: { exists: true, saved: false },
};

function statuses(facts: Partial<HandoverFacts>, skipped = {}) {
  const { steps, left } = buildHandover({ ...MOVED, ...facts }, skipped);
  return { left, status: steps.map((step) => step.status) };
}

describe("buildHandover (10 §3.2)", () => {
  it("売掛金・買掛金と固定資産は、開始残高の登録を待つ", () => {
    expect(statuses({})).toEqual({
      left: 5,
      status: ["open", "open", "waiting", "waiting", "open"],
    });
  });

  it("開始残高の後は、残高のある項目だけを残す", () => {
    expect(
      statuses({
        journal: { throughDate: "2026-11-30", entryCount: 320 },
        hasOpening: true,
        trades: { balance: 12_000n, remaining: 2_000n },
      }),
    ).toEqual({ left: 2, status: ["done", "done", "open", "unneeded", "open"] });
  });

  it("残高と一致すれば済みにする", () => {
    expect(
      statuses({
        hasOpening: true,
        trades: { balance: 12_000n, remaining: 0n },
        assets: { hasBalance: true, matched: true },
        preBook: { exists: true, saved: true },
      }),
    ).toEqual({ left: 1, status: ["open", "done", "done", "done", "done"] });
    expect(
      statuses({ hasOpening: true, assets: { hasBalance: true, matched: false } }).status[3],
    ).toBe("open");
  });

  it("不要は残りに数えず、済んだ後は帳簿の状態を示す", () => {
    const skipped = { "handover-journal": { at: "2026-12-01T00:00:00.000Z", by: "owner" } };
    expect(
      statuses({ hasOpening: true, preBook: { exists: false, saved: false } }, skipped),
    ).toEqual({
      left: 0,
      status: ["skipped", "done", "unneeded", "unneeded", "unneeded"],
    });
    expect(
      statuses({ journal: { throughDate: "2026-11-30", entryCount: 1 } }, skipped).status[0],
    ).toBe("done");
  });

  it("設立の期から始めた会社は仕訳だけ", () => {
    expect(statuses({ founding: true })).toEqual({ left: 1, status: ["open"] });
  });
});
