// Requires features: customers
import { expect, it, vi } from "vitest";
import { parseCsvTable } from "@niho-finance/ledger";
import { readCustomerImport, customerNameKey } from "../src/customer-import-read";
import { previewCustomerImport } from "../src/customer-import";
import { customerExport } from "../src/customer-export";
import type { Db } from "../src/audit";
const users = [{ id: "me", name: "架空担当", email: "worker@example.com" }];
const read = (table: string[][]) =>
  readCustomerImport(
    { table, assigneeId: "me", source: "紹介" },
    users,
    new Date("2027-01-02T00:00:00Z"),
  );

it("表題を飛ばし、会社の連絡先と個人の氏名、住所と複数のメモを読む", () => {
  const result = read([
    ["名簿"],
    [
      "※貴社名（必須）",
      "姓",
      "名",
      "TEL",
      "携帯番号",
      "E-mail",
      "〒",
      "都道府県",
      "番地",
      "肩書",
      "部署",
      "備考",
      "note",
      "担当",
      "種別",
      "電話番号",
    ],
    [
      "㈱架空",
      "例",
      "太郎",
      "300000000",
      "9000000000",
      "a@example.com",
      "000-0000",
      "東京都",
      "一番地",
      "部長",
      "営業",
      "一",
      "二",
      "worker@example.com",
      "会員",
      "",
    ],
    ["", "例", "花子", "03-0000-0000", "", "", "", "", "", "", "", "", "", "", "", ""],
  ]);
  expect(result.columns.slice(-2).map((c) => c.field)).toEqual(["", "メモ"]);
  expect(result.rows[0]).toMatchObject({
    number: 3,
    customer: {
      kind: "company",
      phone: "0300000000",
      address: "〒000-0000 東京都一番地",
      memo: "備考: 一\nnote: 二",
      email: null,
    },
    contact: { name: "例 太郎", mobile: "09000000000", email: "a@example.com", role: "部長 営業" },
  });
  expect(result.rows[1]).toMatchObject({
    customer: { kind: "person", name: "例 花子" },
    contact: null,
  });
});
it("区分と法人の種類を使い、担当の列を判定する", () => {
  const result = read([
    ["取引先名", "区分", "担当"],
    ["架空", "法人", "例"],
    ["架空二", "個人", "例"],
    ["合同会社架空", "", ""],
  ]);
  expect(result.rows.map((r) => r.customer.kind)).toEqual(["company", "person", "company"]);
  expect(result.rows[0]?.contact?.name).toBe("例");
  for (const kind of ["㈱", "合同会社", "公益財団法人", "社会福祉法人", "(医)", "NPO法人"])
    expect(customerNameKey(kind + " かくう")).toBe("カクウ");
  expect(customerNameKey("株式会社")).toBe("株式会社");
});
it("読めない値をメモに残し、日時を日本時間で読む", () => {
  const result = read([
    ["お名前", "代表電話", "メール", "営業担当", "対応日", "内容"],
    ["例", "不明", "誤り", "山田", "昨日", "相談"],
    ["例", "", "", "", "令和元年5月1日", "訪問"],
    ["例", "", "", "", "2099/1/1", "返信"],
    ["", "", "", "", "", "空"],
    ["長".repeat(101)],
  ]);
  expect(result.rows[0]).toMatchObject({
    customer: { memo: "電話: 不明\nメール: 誤り\n担当: 山田", assigneeId: "me" },
    records: [{ content: "昨日\n相談", occurredAt: null }],
  });
  expect(result.rows[1]?.records[0]?.occurredAt?.toISOString()).toBe("2019-04-30T15:00:00.000Z");
  expect(result.rows[2]?.records[0]?.content).toBe("2099/1/1\n返信");
  expect(result.rows.slice(3).every((row) => row.reason)).toBe(true);
});
it("あふれたメモと長い内容を分け、文字を失わない", () => {
  const memo = "例".repeat(8100),
    content = "話".repeat(5100);
  const row = read([
    ["名前", "メモ", "内容"],
    ["例", memo, content],
  ]).rows[0]!;
  expect(row.records.map((r) => r.content.length)).toEqual([5000, 100, 5000, 1100]);
  expect(
    row.customer.memo +
      row.records
        .slice(2)
        .map((r) => r.content)
        .join(""),
  ).toBe(memo);
});
it("同じ会社をまとめ、個人は電話かメールも一致したときだけまとめる", async () => {
  const db = {
    user: { findMany: () => users },
    customer: { findMany: () => [] },
  } as unknown as Db;
  const table = [
    ["顧客名", "電話"],
    ["㈱架空", ""],
    ["架空株式会社", ""],
    ["例", "03-0000-0000"],
    ["例", ""],
    ["例", "0300000000"],
  ];
  const preview = await previewCustomerImport(db, { table });
  expect(preview.rows.map((r) => r.first)).toEqual([2, 2, 4, 5, 4]);
});
it("顧客の書き出しをそのまま読み、明示された連絡先の欄を区別する", async () => {
  const customer = {
    kind: "company",
    name: "=架空",
    createdAt: new Date(),
    email: "a@example.com",
    memo: "'例",
    assignee: users[0],
    contacts: [
      { name: "例", phone: "03-0000-0000" },
      { name: "別", mobile: "090-0000-0000" },
    ],
  };
  const groupBy = vi.fn(() => []);
  const db = {
    customer: { findMany: () => [customer] },
    customerRecord: { groupBy },
    customerTask: { groupBy },
    deal: { groupBy },
  } as unknown as Db;
  const { csv, count } = await customerExport(db, "customers");
  expect(count).toBe(2);
  expect(csv).toContain("'=架空");
  const result = read(parseCsvTable(csv));
  expect(result.columns.slice(-4).map((c) => c.field)).toEqual(["", "", "", ""]);
  expect(result.rows[0]).toMatchObject({
    customer: { name: "=架空", email: "a@example.com", memo: "'例", assigneeId: "me" },
    contact: { name: "例", phone: "03-0000-0000" },
  });
  expect(result.rows[1]?.contact?.mobile).toBe("090-0000-0000");
});

it("見出しの終わりの語で読み、コードや番号の列を名前につなげない", () => {
  const fields = (heading: string[], ...rows: string[][]) =>
    read([heading, ...(rows.length ? rows : [["値"]])]).columns.map((c) => c.field);
  expect(
    fields([
      "取引先コード",
      "会社名（正式）",
      "会社電話",
      "会社住所",
      "案件名",
      "登録日",
      "氏名（カナ）",
      "得意先名カナ",
      "住所カナ",
      "メールアドレス（会社）",
      "担当者電話番号",
      "FAX",
    ]),
  ).toEqual([
    "",
    "会社名",
    "電話",
    "住所",
    "",
    "",
    "氏名のふりがな",
    "顧客名のふりがな",
    "",
    "メール",
    "連絡先の電話",
    "",
  ]);
  expect(fields(["取引先", "名前", "電話1", "電話2", "セイ", "メイ"])).toEqual([
    "顧客名",
    "氏名",
    "電話",
    "メモ",
    "氏名のふりがな",
    "氏名のふりがな",
  ]);
  expect(fields(["名前", "担当者"], ["例", "架空担当"], ["例二", "架空担当"])).toEqual([
    "顧客名",
    "担当",
  ]);
  expect(fields(["会社名", "担当者"], ["例", "架空担当"], ["例二", "山田"])).toEqual([
    "会社名",
    "氏名",
  ]);
  expect(fields(["会社名", "お客様名", "担当"])).toEqual(["会社名", "顧客名", "担当"]);
  expect(fields(["会社名", "担当"])).toEqual(["会社名", "氏名"]);
});
it("見出しの無い表の 1 行目と、会社名と並ぶ顧客名を捨てない", () => {
  const plain = read([["架空商事", "03-0000-0000"]]);
  expect(plain).toMatchObject({
    hasName: false,
    columns: [{ title: "1 列目", examples: ["架空商事"] }, { title: "2 列目" }],
  });
  const mapped = readCustomerImport(
    { table: [["架空商事", "03-0000-0000"]], mapping: ["顧客名", "電話"] },
    users,
  );
  expect(mapped.rows).toMatchObject([{ number: 1, customer: { name: "架空商事" } }]);
  const both = read([
    ["会社名", "お客様名", "電話2", "メール"],
    ["架空商事", "例 太郎", "03-0000-0001", "a@example.com"],
    ["", "例 花子", "", "b@example.com"],
  ]);
  expect(both.rows).toMatchObject([
    {
      customer: { name: "架空商事", phone: "03-0000-0001", email: null },
      contact: { name: "例 太郎", email: "a@example.com" },
    },
    { customer: { name: "例 花子", kind: "person", email: "b@example.com" }, contact: null },
  ]);
});
it("名字だけの担当を読み、同じ名字が 2 人いれば読まない", () => {
  const people = [
    { id: "a", name: "架空 一", email: "a@example.com" },
    { id: "b", name: "例示 二", email: "b@example.com" },
    { id: "c", name: "例示 三", email: "c@example.com" },
  ];
  const { rows } = readCustomerImport(
    {
      table: [
        ["顧客名", "担当"],
        ["例", "架空"],
        ["例二", "例示"],
      ],
    },
    people,
  );
  expect(rows[0]?.customer.assigneeId).toBe("a");
  expect(rows[1]?.customer).toMatchObject({ assigneeId: null, memo: "担当: 例示" });
});
