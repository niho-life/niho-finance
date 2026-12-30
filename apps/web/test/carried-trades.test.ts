import { describe, expect, it } from "vitest";
import { readRows } from "../app/(app)/settings/fiscal-years/carried-trades/rows";
const accounts = [
  { id: "receivable", code: "1200", name: "売掛金" },
  { id: "unpaid", code: "2100", name: "未払金" },
];
function read(text: string) {
  const data = new FormData();
  data.set("table", text);
  return readRows(data, accounts, true);
}
describe("売掛金・買掛金の引き継ぎ", () => {
  it("貼り付けた表の見出し、科目名と番号、日付を読む", () => {
    const parsed = read(
      "摘要\t支払期日\t取引先名\t取引日\t残額\t勘定科目\t請求書番号\n制作\t2026/4/1\t架空商店\t2026/3/2\t1,200\t売掛金\t甲\n備品\t2026/4/3\t架空商店\t2026/3/4\t800\t2100\t",
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toMatchObject([
      {
        accountId: "receivable",
        amount: 1200n,
        occurredOn: "2026-03-02",
        dueDate: "2026-04-01",
        sourceNumber: "甲",
      },
      { accountId: "unpaid", amount: 800n },
    ]);
  });
  it("請求額と残額の列が両方あれば止め、読み取らない列を返す", () => {
    const head = "取引先\t科目\t発生日\t期日\t内容\t";
    const row = "架空商店\t1200\t2026/3/1\t2026/4/30\t制作\t";
    expect(() => read(`${head}金額\t残高\n${row}5000\t2000`)).toThrow("1 列だけ");
    const parsed = read(`${head}残高\t担当者\n${row}2000\t架空`);
    expect(parsed.ignored).toEqual(["担当者"]);
    expect(parsed.rows[0]?.amount).toBe(2000n);
  });
  it("引用符を含むCSV、空行、誤った向きと金額を行ごとに扱う", () => {
    const parsed = read(
      '取引先,科目,発生日,期日,金額,内容,向き\n架空商店,1200,2026-03-01,2026-03-03,"1,200","制作,印刷",売掛\n\n架空商店,2100,2026-03-01,2026-03-03,1.2,備品,不明',
    );
    expect(parsed.lines).toEqual([2, 4]);
    expect(parsed.rows[0]).toMatchObject({
      direction: "receivable",
      amount: 1200n,
      title: "制作,印刷",
    });
    expect(parsed.rows[1]?.amount).toBe(0n);
    expect(parsed.errors[0]?.row).toBe(4);
  });
});
