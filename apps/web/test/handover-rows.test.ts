import { buildHandover, type HandoverFacts } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import { handoverRows } from "@/app/(app)/settings/handover/rows";

const facts: HandoverFacts = {
  founding: false,
  journal: { throughDate: "2026-11-30", entryCount: 1320 },
  hasOpening: true,
  trades: { balance: 1_500_000n, remaining: 1_200_000n },
  assets: { hasBalance: true, matched: false },
  preBook: { exists: false, saved: false },
};

describe("引き継ぎの一覧 (10 §3.2)", () => {
  it("状態と、最初の残りだけの主ボタンを出す", () => {
    const rows = handoverRows(buildHandover(facts, {}), true);
    expect(rows.map((row) => row.state)).toEqual([
      "2026/11/30 まで · 1,320 件",
      "済み",
      "残り 1,200,000 円",
      "台帳と開始残高に差額",
      "導入前の期なし",
    ]);
    expect(rows.map((row) => row.link && [row.link.label, row.link.primary])).toEqual([
      ["見る", false],
      ["見る", false],
      ["登録する", true],
      ["登録する", false],
      null,
    ]);
  });

  it("経理には、管理者だけが登録する項目を「見る」で出す", () => {
    const rows = handoverRows(buildHandover(facts, {}), false);
    expect(rows.map((row) => row.link?.label)).toEqual([
      "見る",
      "見る",
      "見る",
      "登録する",
      undefined,
    ]);
  });

  it("開始残高の前は、後の項目に行き先を出さない", () => {
    const rows = handoverRows(
      buildHandover({ ...facts, journal: null, hasOpening: false }, {}),
      true,
    );
    expect(rows.map((row) => row.link?.primary ?? null)).toEqual([true, false, null, null, null]);
    expect(rows[2]!.state).toBe("開始残高の登録が先");
  });
});
