import type * as Database from "@niho-finance/db";
import { describe, expect, it, vi } from "vitest";
import {
  checkDraftAmounts,
  listInvoiceDocumentsAfter,
  listJournalEntriesAfter,
  type Db,
  type Tx,
} from "@niho-finance/db";
import { LedgerValidationError } from "@niho-finance/ledger";
import { toApiError } from "../src/errors";
import { safeYen } from "../src/fields";
import { parseJson } from "../src/http";
import { entryOperations } from "../src/operations/entries";
import { invoiceOperations } from "../src/operations/invoices";

const books = vi.hoisted(() => ({
  detail: vi.fn(),
  checkCard: vi.fn(),
  withDocument: vi.fn(),
  simple: vi.fn(),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Database>()),
  getJournalEntryDetail: books.detail,
  checkInvoiceCardPayment: books.checkCard,
  postSimpleEntryWithDocument: books.withDocument,
  postSimpleEntry: books.simple,
}));

const operation = (name: string) =>
  [...entryOperations.operations, ...invoiceOperations.operations].find((op) => op.name === name)!;
const input = (name: string) => operation(name).input;
it.each(["invoices.record_payment", "invoices.void"])(
  "%s checks before the write transaction",
  async (name) => {
    const op = operation(name);
    if (op.method === "GET" || !op.prepare) throw new Error("Expected a prepared write");
    const prepare = () =>
      op.prepare!(
        {} as Db,
        { id: "invoice-1" },
        {
          actor: "tester@example.com",
          now: new Date(),
          scopes: [],
          integrationId: "integration",
        },
      );
    for (const state of ["recorded", "review"]) {
      books.checkCard.mockResolvedValueOnce(state);
      await expect(prepare()).rejects.toMatchObject({ code: "conflict" });
    }
    books.checkCard.mockResolvedValueOnce("unknown");
    await expect(prepare()).resolves.toBeUndefined();
  },
);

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

describe("取引と請求書のページ送り", () => {
  it("先方の番号で引いた ID と給与の除外を続きの行と取得範囲の両方に適用する", async () => {
    const entryDate = new Date("2027-01-01");
    const findFirst = vi.fn().mockResolvedValue({ entryDate, no: 12, id: "b" });
    const findMany = vi.fn().mockResolvedValue([]);
    const db = { journalEntry: { findFirst, findMany } } as unknown as Db;
    await listJournalEntriesAfter(
      db,
      { status: "all", partner: "p" },
      { ids: ["a", "b"], after: "b", take: 3 },
    );
    const where = {
      id: { in: ["a", "b"] },
      sourceKind: { not: "payroll" },
      AND: [{ lines: { some: { partnerId: "p" } } }],
    };
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { AND: [where, { id: "b" }] } }),
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 3,
        where: {
          ...where,
          OR: [
            { entryDate: { lt: entryDate } },
            { entryDate, no: { lt: 12 } },
            { entryDate, no: 12, id: { lt: "b" } },
          ],
        },
      }),
    );
    findFirst.mockResolvedValueOnce(null);
    expect(await listJournalEntriesAfter(db, {}, { after: "missing", take: 3 })).toBeNull();
    expect(findMany).toHaveBeenCalledTimes(1);
  });
  it("請求書類の続きは 3 種類とも同じ発行日と ID で絞り、必要な件数だけ読む", async () => {
    const issue_date = new Date("2027-01-01");
    const query = vi
      .fn<
        (
          strings: TemplateStringsArray,
          sql: { strings: string[]; values: unknown[] },
          limit: number,
        ) => Promise<unknown[]>
      >()
      .mockResolvedValueOnce([{ id: "b", issue_date, kind: "receipt" }])
      .mockResolvedValueOnce([]);
    const findMany = vi.fn().mockResolvedValue([]);
    const db = {
      $queryRaw: query,
      invoice: { findMany },
      receipt: { findMany },
      apiReceiptDraft: { findMany },
    } as unknown as Db;
    await listInvoiceDocumentsAfter(
      db,
      { partnerId: "p", from: "2027-01-01" },
      { today: "2027-01-01", after: "b", take: 3 },
    );
    const [, { strings: parts, values }, limit] = query.mock.calls[1]!;
    const params: unknown[] = [...values, limit];
    expect(parts.join("?").match(/\(issue_date, id\) < /g)).toHaveLength(3);
    expect(params.filter((value) => value === issue_date)).toHaveLength(3);
    expect(params.filter((value) => value === 3)).toHaveLength(4);
    expect(params.filter((value) => value === "p")).toHaveLength(3);
    expect(findMany).toHaveBeenCalledTimes(3);
  });
});

describe("下書きの金額", () => {
  it("画面の上限を行と合計の両方に適用する", () => {
    const max = 999_999_999_999_999n;
    expect(() => checkDraftAmounts([max, -max])).not.toThrow();
    for (const values of [
      [max + 1n, 1n],
      [-max - 1n, 1n],
      [max, max, max * 2n],
    ])
      expect(() => checkDraftAmounts(values)).toThrow("15 桁");
  });
});

describe("取引の登録と取消", () => {
  const context = {
    now: new Date(),
    actor: "system",
    integrationId: "test",
    scopes: ["entries:write"],
  };
  const tx = {
    account: { findUnique: vi.fn().mockResolvedValue({ id: "account" }) },
  } as unknown as Tx;
  it("給与の取消で権限のないキーには個別の理由を読ませない", async () => {
    const op = operation("entries.void");
    if (op.method === "GET") throw new Error("unexpected method");
    for (const sourceId of ["payout:example", "bonus", "retirement", "year-end"]) {
      books.detail.mockResolvedValueOnce({
        sourceId,
        sourceKind: "payroll",
        get blockedReason() {
          throw new Error("blockedReason was read");
        },
      });
      await expect(
        op.run(tx, { id: "entry", reason: "誤り" }, context, undefined),
      ).rejects.toMatchObject({
        status: 422,
        message: "給与に関わる取引は給与の画面で取り消してください",
      });
    }
  });
  it("証憑を指定した登録は証憑の検査を通す", async () => {
    const op = operation("entries.create_income_expense");
    if (op.method === "GET") throw new Error("unexpected method");
    books.withDocument.mockResolvedValue({ id: "entry" });
    const body = {
      entryDate: "2027-01-01",
      type: "expense",
      accountCode: "5330",
      taxCategoryCode: "purchase_10",
      amount: 1100,
      description: "架空の支出",
      walletId: "wallet",
      partnerId: "partner",
      documentId: "document",
    };
    await op.run(tx, op.input.parse(body), context, undefined);
    expect(books.withDocument).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ amount: "1100", partnerId: "partner" }),
      "document",
      context,
    );
    expect(books.simple).not.toHaveBeenCalled();
  });
});
