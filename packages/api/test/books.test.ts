import { describe, expect, it } from "vitest";
import { LedgerValidationError } from "@niho-finance/ledger";
import { toApiError } from "../src/errors";
import { safeYen } from "../src/fields";
import { parseJson } from "../src/http";
import { OPERATION_GROUPS } from "../src/operations";

const input = (name: string) =>
  OPERATION_GROUPS.flatMap((group) => group.operations).find((op) => op.name === name)!.input;
describe("取引と請求書の入力", () => {
  it("通常の仕訳だけを受け、明細の未知の項目を断る", () => {
    const schema = input("entries.create_journal");
    const row = { side: "debit", accountCode: "5330", taxCategoryCode: "purchase_10", amount: 10 };
    const body = {
      entryDate: "2027-01-01",
      description: "備品",
      lines: [row, { ...row, side: "credit" }],
    };
    expect(schema.safeParse(body).success).toBe(true);
    expect(schema.safeParse({ ...body, kind: "adjusting" }).success).toBe(false);
    expect(schema.safeParse({ ...body, lines: [{ ...row, accountId: "a" }] }).success).toBe(false);
  });
  it("取引先を二重に指定できない", () => {
    const schema = input("entries.create_income_expense");
    const body = {
      type: "income",
      entryDate: "2027-01-01",
      description: "売上",
      amount: 100,
      accountCode: "4000",
      taxCategoryCode: "sales_10",
      partnerId: "p",
      walletId: "w",
    };
    expect(schema.safeParse(body).success).toBe(true);
    expect(schema.safeParse({ ...body, partnerExternalId: "C-1" }).success).toBe(false);
  });
  it("数量と単価は文字列だけを受ける", () => {
    const schema = input("invoices.create");
    const line = {
      name: "作業",
      quantity: "1.5",
      unitPrice: "100.50",
      taxCategoryCode: "sales_10",
    };
    const body = {
      docType: "invoice",
      issueDate: "2027-01-01",
      partnerId: "p",
      pricesIncludeTax: true,
      lines: [line],
    };
    expect(schema.safeParse(body).success).toBe(true);
    for (const change of [
      { unitPrice: 100 },
      { quantity: 1 },
      { extra: true },
      { quantity: "1e3" },
    ])
      expect(schema.safeParse({ ...body, lines: [{ ...line, ...change }] }).success).toBe(false);
  });
  it("業務の項目名を明細の位置を保って変換する", () => {
    const error = new LedgerValidationError([
      { code: "UNBALANCED", field: "lines.0.accountId", message: "科目を確認してください" },
    ]);
    expect(toApiError(error)?.extra.errors?.[0]?.field).toBe("lines.0.accountCode");
  });
});
describe("JSON の数", () => {
  it.each(["1.0", "1e3", "1.00000000000000001", "9007199254740992", "-9007199254740992"])(
    "丸める前の %s を断る",
    (token) => {
      try {
        parseJson('{"lines":[{"amount":' + token + "}]}");
        throw new Error("accepted");
      } catch (error) {
        expect(toApiError(error)?.toProblem()).toMatchObject({
          status: 400,
          errors: [{ field: "lines.0.amount" }],
        });
      }
    },
  );
  it("安全な整数の両端を返し、範囲外の金額は例外にする", () => {
    expect(parseJson("[-9007199254740991,9007199254740991,0]")).toEqual([
      -Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER,
      0,
    ]);
    expect(safeYen(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => safeYen(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow(RangeError);
  });
});
