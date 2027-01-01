import { describe, expect, it, vi } from "vitest";
import { beforeEmployeeSave, parseEmployeeCsv, previewEmployeeCsv } from "../src/employees";
import type { Db } from "../src/audit";
import type { Feature } from "../src/features/types";
import type { Tx } from "../src/transaction";

const csv = (text: string) => new TextEncoder().encode(text);
const header = "名前,区分,入社日,メール\n";
describe("従業員の CSV", () => {
  it("UTF-8 の BOM と Shift_JIS を読み、空欄を従業員にする", () => {
    expect(
      parseEmployeeCsv(csv("\uFEFF" + header + "架空 花子,,2027-01-01,"), true)[0],
    ).toMatchObject({
      name: "架空 花子",
      kind: "employee",
      errors: [],
    });
    const bytes = new Uint8Array([
      0x96,
      0xbc,
      0x91,
      0x4f,
      44,
      0x93,
      0xfc,
      0x8e,
      0xd0,
      0x93,
      0xfa,
      10,
      0x8e,
      0x52,
      0x93,
      0x63,
      ...csv(",2027-01-01"),
    ]);
    expect(parseEmployeeCsv(bytes, false)[0]).toMatchObject({ name: "山田", errors: [] });
  });
  it("列名の違い、重複、経理のメール列と 201 行を拒む", () => {
    for (const text of [
      "氏名,入社日\n架空,2027-01-01",
      "名前,名前,入社日\n架空,架空,2027-01-01",
      header + "架空,,2027-01-01,",
      "名前,入社日\n" + "架空,2027-01-01\n".repeat(201),
    ])
      expect(() => parseEmployeeCsv(csv(text), false)).toThrow();
  });
  it("日付とメールの重複を行別に返す", () => {
    const rows = parseEmployeeCsv(
      csv(header + "架空,,2027/01/01,A@example.com\n架空,役員,2027-02-29,a@example.com"),
      true,
    );
    expect(rows[0]).toMatchObject({ hiredOn: "2027-01-01", errors: [] });
    expect(rows[1]?.errors.join()).toContain("入社日");
    expect(rows[1]?.errors.join()).toContain("重複");
  });
  it("区分は日本語だけを受け、スラッシュの日付も実在を確かめる", () => {
    const rows = parseEmployeeCsv(
      csv(header + "架空,役員,2027/1/1,\n架空,officer,2027/1/1,\n架空,employee,2027/2/29,"),
      true,
    );
    expect(rows[0]).toMatchObject({ kind: "officer", hiredOn: "2027-01-01", errors: [] });
    expect(rows[1]?.errors.join()).toContain("区分");
    expect(rows[2]?.errors.join()).toContain("区分");
    expect(rows[2]?.errors.join()).toContain("入社日");
  });
  it("在職者の同名と CSV 内の同名を示す", async () => {
    const db = {
      employee: { findMany: vi.fn().mockResolvedValue([{ name: "架空" }]) },
      user: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as Db;
    const result = await previewEmployeeCsv(
      db,
      csv(header + "架空,,2027-01-01,\n架空,,2027-01-01,"),
      { role: "owner", actor: "owner@example.com" },
    );
    expect(result.rows).toMatchObject([
      { duplicate: true, repeated: false },
      { duplicate: true, repeated: true },
    ]);
  });
});

it("保存前の宣言へ同じ取引と変更を渡し、拒否を伝える", async () => {
  const tx = {} as Tx;
  const beforeEmployeeSaveHook = vi.fn().mockRejectedValue(new Error("退職日"));
  const declarations = [{}, { beforeEmployeeSave: beforeEmployeeSaveHook }] as Feature[];
  const before = {
    id: "person",
    name: "架空",
    kind: "employee",
    hiredOn: null,
    leftOn: null,
  } as const;
  const change = {
    before,
    after: { ...before, leftOn: "2027-01-01" as const },
    actor: "owner@example.com",
  };
  await expect(beforeEmployeeSave(declarations, tx, change)).rejects.toThrow("退職日");
  expect(beforeEmployeeSaveHook).toHaveBeenCalledWith(tx, change);
});
