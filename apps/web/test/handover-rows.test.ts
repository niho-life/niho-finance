import { buildHandover, type HandoverFacts } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import { assetReturn } from "@/app/(app)/closing/assets/_lib/return";
import { handoverRows } from "@/app/(app)/settings/handover/rows";

const facts: HandoverFacts = {
  founding: false,
  journal: { throughDate: "2026-11-30", entryCount: 1320 },
  hasOpening: true,
  trades: { any: true, remaining: 1_200_000n },
  assets: { any: true, matched: false, difference: 1200n },
  preBook: { years: [], missing: [], losses: 0 },
  payroll: null,
};
const owner = true;

describe("引き継ぎの一覧 (10 §3.2)", () => {
  it("状態と、最初の残りだけの主ボタンを出す", () => {
    const rows = handoverRows(buildHandover(facts, {}), owner);
    expect(rows[3]?.link?.href).toBe("/closing/assets?from=handover");
    expect(rows.map((row) => row.state)).toEqual([
      "2026/11/30 まで · 1,320 件",
      "済み",
      "残り 1,200,000 円",
      "台帳と開始残高に差額 1,200 円",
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

  it("導入前の期は、売上の無い期と繰越欠損金を示す", () => {
    const state = (preBook: HandoverFacts["preBook"]) =>
      handoverRows(buildHandover({ ...facts, preBook }, {}), owner)[4]!.state;
    expect(state({ years: [6, 7], missing: [6, 7], losses: 1 })).toBe(
      "第 6 期・第 7 期の売上が未登録",
    );
    expect(state({ years: [6, 7], missing: [], losses: 2 })).toBe("済み · 繰越欠損金 2 件");
    expect(state({ years: [6, 7], missing: [], losses: 0 })).toBe("済み · 繰越欠損金なし");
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
      owner,
    );
    expect(rows.map((row) => row.link?.primary ?? null)).toEqual([true, false, null, null, null]);
    expect(rows[2]!.state).toBe("開始残高の登録が先");
  });

  it("導入前の給与は、給与を扱う人だけに項目を出す", () => {
    const row = (payroll: HandoverFacts["payroll"]) =>
      handoverRows(buildHandover({ ...facts, payroll }, {}), false).at(-1)!;
    expect(row({ registered: 2, missing: 3 })).toMatchObject({
      title: "導入前の給与",
      state: "3 人が未登録",
      link: { label: "取り込む" },
    });
    expect(row({ registered: 5, missing: 0 })).toMatchObject({
      state: "済み · 5 人",
      link: { label: "見る" },
    });
    expect(row({ registered: 0, missing: 0 })).toMatchObject({
      state: "対象の給与なし",
      link: null,
    });
    // Without the permission the facts have no 給与 at all: no row, and nothing counted as left.
    expect(row(null).key).not.toBe("handover-payroll");
    const left = (payroll: HandoverFacts["payroll"]) =>
      buildHandover({ ...facts, payroll }, {}).left;
    expect(left({ registered: 0, missing: 3 })).toBe(left(null) + 1);
  });
});

it("固定資産の戻り先は引き継ぎの指定だけ受け取る", () => {
  expect(assetReturn("handover").back).toEqual({ href: "/settings/handover", label: "引き継ぎ" });
  expect(assetReturn("https://example.invalid").back.href).toBe("/closing/assets");
});
