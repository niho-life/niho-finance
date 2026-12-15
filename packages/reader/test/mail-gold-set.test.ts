import { describe, expect, it } from "vitest";
import { parseMailReading } from "../src/reading";

const base = {
  documentType: "receipt",
  legible: true,
  issuerName: "架空販売株式会社",
  registrationNumber: null,
  transactionDate: "2026-12-10",
  currency: "JPY",
  totalAmount: 1100,
  rates: [],
  description: "架空の商品代",
  role: "transaction",
};

function mail(
  attachments: Array<{
    fileId: string;
    type: "receipt" | "invoice" | "estimate" | "supporting" | "non_transaction";
    confidence: "high" | "medium" | "low";
    reason: string;
    transactionGroup: string | null;
  }>,
  transactions: Array<{
    groupId: string;
    primaryFileId: string | null;
    paid: boolean;
    reading?: object;
  }> = [],
) {
  return {
    role: transactions.length ? "transaction" : "non_transaction",
    attachments,
    transactions: transactions.map(({ reading, ...transaction }) => ({
      ...transaction,
      reading: { ...base, ...reading },
    })),
  };
}

describe("mail reading gold set", () => {
  it.each([
    ["seal", "印影データ", "non_transaction"],
    ["logo", "ロゴ画像", "non_transaction"],
    ["product", "購入した商品の画像", "non_transaction"],
    ["terms", "利用規約", "non_transaction"],
  ] as const)("classifies the fictional %s fixture as non-evidence", (id, reason, type) => {
    const result = parseMailReading(
      mail([{ fileId: id, type, confidence: "high", reason, transactionGroup: null }]),
      [id],
    );
    expect(result.attachments[0]).toMatchObject({ type: "non_transaction", confidence: "high" });
    expect(result.transactions).toEqual([]);
  });

  it.each([
    ["receipt", "receipt"],
    ["invoice", "invoice"],
    ["estimate", "estimate"],
  ] as const)("keeps the fictional %s fixture as evidence", (id, type) => {
    const result = parseMailReading(
      mail(
        [{ fileId: id, type, confidence: "high", reason: "取引書類", transactionGroup: "g1" }],
        [{ groupId: "g1", primaryFileId: id, paid: type === "receipt" }],
      ),
      [id],
    );
    expect(result.attachments[0]?.type).toBe(type);
    expect(result.transactions).toHaveLength(1);
  });

  it("groups an invoice and receipt once, chooses the receipt and marks it paid", () => {
    const result = parseMailReading(
      mail(
        [
          {
            fileId: "invoice",
            type: "invoice",
            confidence: "high",
            reason: "請求額と期限",
            transactionGroup: "purchase-1",
          },
          {
            fileId: "receipt",
            type: "receipt",
            confidence: "high",
            reason: "同じ請求番号の領収書",
            transactionGroup: "purchase-1",
          },
        ],
        [{ groupId: "purchase-1", primaryFileId: "invoice", paid: false }],
      ),
      ["invoice", "receipt"],
    );
    expect(result.transactions[0]).toMatchObject({ primaryFileId: "receipt", paid: true });
  });

  it("classifies a clear signature as non-evidence, keeps uncertainty reviewable and supports body-only transactions", () => {
    expect(
      parseMailReading(
        mail([
          {
            fileId: "signature",
            type: "non_transaction",
            confidence: "high",
            reason: "署名画像だけ",
            transactionGroup: null,
          },
        ]),
        ["signature"],
      ).attachments[0]?.confidence,
    ).toBe("high");
    expect(
      parseMailReading(
        mail([
          {
            fileId: "ambiguous",
            type: "non_transaction",
            confidence: "low",
            reason: "署名か取引書類か不確実",
            transactionGroup: null,
          },
        ]),
        ["ambiguous"],
      ).attachments[0]?.confidence,
    ).toBe("low");
    const bodyOnly = parseMailReading(
      mail([], [{ groupId: "body", primaryFileId: null, paid: true }]),
      [],
    );
    expect(bodyOnly.transactions[0]).toMatchObject({ primaryFileId: null, paid: true });
    const paidInvoice = parseMailReading(
      mail(
        [],
        [
          {
            groupId: "body",
            primaryFileId: null,
            paid: true,
            reading: { documentType: "invoice" },
          },
        ],
      ),
      [],
    );
    expect(paidInvoice.transactions[0]?.reading.documentType).toBe("receipt");
  });

  it("rejects missing attachments and cross-group primary references", () => {
    expect(() => parseMailReading(mail([]), ["missing"])).toThrow("形式");
    expect(() =>
      parseMailReading(
        mail(
          [
            {
              fileId: "receipt",
              type: "receipt",
              confidence: "high",
              reason: "領収書",
              transactionGroup: "g1",
            },
          ],
          [{ groupId: "g2", primaryFileId: "receipt", paid: true }],
        ),
        ["receipt"],
      ),
    ).toThrow("形式");
  });
});
