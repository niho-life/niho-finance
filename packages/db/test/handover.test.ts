import { describe, expect, it } from "vitest";
import { buildHandover, type HandoverFacts } from "../src/handover";

/** A company that moved in its 8th year and has brought nothing over yet. */
const MOVED: HandoverFacts = {
  founding: false,
  journal: null,
  hasOpening: false,
  trades: { any: false, remaining: 0n },
  assets: { any: false, matched: true, difference: 0n },
  preBook: { years: [6, 7], missing: [6, 7], losses: 0 },
  payroll: null,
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
        trades: { any: true, remaining: 2_000n },
      }),
    ).toEqual({ left: 2, status: ["done", "done", "open", "unneeded", "open"] });
  });

  it("残高と一致すれば済みにする", () => {
    expect(
      statuses({
        hasOpening: true,
        trades: { any: true, remaining: 0n },
        assets: { any: true, matched: true, difference: 0n },
        preBook: { years: [6, 7], missing: [], losses: 0 },
      }),
    ).toEqual({ left: 1, status: ["open", "done", "done", "done", "done"] });
    expect(
      statuses({ hasOpening: true, assets: { any: true, matched: false, difference: 1200n } })
        .status[3],
    ).toBe("open");
  });

  it("1 期でも売上が無ければ、導入前の期を残す", () => {
    expect(statuses({ preBook: { years: [6, 7], missing: [6], losses: 2 } }).status[4]).toBe(
      "open",
    );
  });

  it("不要は残りに数えず、済んだ後は帳簿の状態を示す", () => {
    const skipped = { "handover-journal": { at: "2026-12-01T00:00:00.000Z", by: "owner" } };
    expect(
      statuses({ hasOpening: true, preBook: { years: [], missing: [], losses: 0 } }, skipped),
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

  it("給与機能があれば、導入前の給与を最後に足す", () => {
    const status = (payroll: HandoverFacts["payroll"], founding = false) =>
      statuses({ payroll, founding }).status;
    expect(status({ registered: 0, missing: 2 })).toHaveLength(6);
    expect(status({ registered: 0, missing: 2 }, true)).toEqual(["open", "open"]);
    expect(status({ registered: 1, missing: 1 }, true)[1]).toBe("open");
    expect(status({ registered: 2, missing: 0 }, true)[1]).toBe("done");
    expect(status({ registered: 0, missing: 0 }, true)[1]).toBe("unneeded");
  });
});
