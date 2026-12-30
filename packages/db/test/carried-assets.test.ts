import { describe, expect, it } from "vitest";
import { assetSchedule, validateAssetCarry, type ScheduleYear } from "../src/fixed-assets";
import {
  previewFixedAssetImport,
  importFixedAssets,
  fixedAssetImportHeader,
} from "../src/fixed-asset-import";
import type { Db } from "../src/audit";

describe("引き継ぎの固定資産", () => {
  it("年額変更後も確定済みの償却額と期末簿価を保つ", () => {
    const years: ScheduleYear[] = [
      {
        id: "first",
        no: 8,
        startDate: "2026-04-01",
        endDate: "2027-03-31",
        status: "closed",
        lockedThrough: null,
        accountingMethod: "tax_inclusive",
      },
      {
        id: "next",
        no: 9,
        startDate: "2027-04-01",
        endDate: "2028-03-31",
        status: "open",
        lockedThrough: null,
        accountingMethod: "tax_inclusive",
      },
    ];
    const asset = {
      id: "tool",
      method: "manual_annual",
      acquisitionDate: "2006-03-31",
      carriedAccumulated: 300000n,
      cost: 600000n,
      usefulLifeYears: null,
      annualAmount: 80000n,
      disposedOn: null,
    } as const;
    const postings = new Map([
      [
        "tool",
        new Map([
          [
            "first",
            { net: 50000n, live: [{ id: "posted", no: 1, entryDate: "2027-03-31" as const }] },
          ],
        ]),
      ],
    ]);
    const rows = assetSchedule(asset, years, postings);
    expect(rows[0]).toMatchObject({ amount: 50000n, closing: 250000n });
    expect(rows[1]).toMatchObject({ opening: 250000n, amount: 80000n, closing: 170000n });
  });
  it("設立の期と供用日、累計額の組み合わせを検査する", () => {
    const choice = {
      method: "straight_line",
      cost: 600000n,
      acquisitionDate: "2025-04-01",
      accountCode: "1510",
      usefulLifeYears: 5,
      carriedAccumulated: 0n,
      carriedRevisedBase: null,
      monthsBefore: null,
      annualAmount: null,
    } as const;
    expect(() => validateAssetCarry(choice, choice.acquisitionDate, null)).toThrow();
    expect(() => validateAssetCarry(choice, "2026-04-01", "2026-04-01")).toThrow();
    expect(() =>
      validateAssetCarry(
        { ...choice, carriedAccumulated: null },
        choice.acquisitionDate,
        "2026-04-01",
      ),
    ).toThrow();
    expect(
      validateAssetCarry(choice, choice.acquisitionDate, "2026-04-01").carriedAccumulated,
    ).toBe(0n);
  });
  it("貼り付けの列を推定し、重複と行ごとの誤りを返す", async () => {
    const db = {
      fiscalYear: { findFirst: () => ({ id: "year", no: 8, startDate: new Date("2026-04-01") }) },
      company: { findFirst: () => ({ foundedOn: new Date("2019-11-02") }) },
      account: {
        findMany: () => [
          {
            id: "tools",
            code: "1510",
            name: "工具器具備品",
            group: "fixed_assets",
            standardChart: true,
          },
        ],
      },
      fixedAsset: {
        findMany: () => [
          { name: "架空の工具", acquisitionDate: new Date("2024-04-01"), cost: 600000n },
        ],
      },
      $queryRaw: () => [],
    } as unknown as Db;
    const table = [
      "取得金額\t名称\t科目\t購入日\t償却法\t耐用年数\t償却累計額",
      "600,000\t架空の工具\t1510\t2024/4/1\t定率法\t4\t450000",
      "600000\t架空の備品\t1510\t2024/4/1\t定額法\t5\t600000",
    ].join("\n");
    const { rows } = await previewFixedAssetImport(db, table);
    expect(rows[0]).toMatchObject({ error: "", duplicate: true });
    expect(rows[1]?.error).toContain("期首の償却累計額");
    await expect(importFixedAssets(db, table, { actor: "tester@example.com" })).rejects.toThrow(
      "1 行",
    );
    expect(fixedAssetImportHeader).toHaveLength(12);
    const lump = (cost: string, header = "経過月数\t備考", cells = "12\t架空") =>
      previewFixedAssetImport(
        db,
        `名前\t科目\t取得日\t取得価額\t償却方法\t償却累計額\t${header}\n架空の棚\t1510\t2024/4/1\t${cost}\t一括\t100000\t${cells}`,
      );
    const read = await lump("180001");
    expect(read.ignored).toEqual(["備考"]);
    expect(read.rows[0]).toMatchObject({ error: "" });
    expect(read.rows[0]?.cells[9]).toBe("12");
    expect((await lump("1800,01")).rows[0]?.error).toContain("桁区切り");
    await expect(lump("180001", "期首償却累計額", "90000")).rejects.toThrow("1 列だけ");
  });
});
