import { z } from "zod";
import {
  detectCsvFormat,
  parseStatement,
  readStatementTable,
  writeZenginTransfer,
  ZENGIN_TRANSFER_KINDS,
  zenginAccountTables,
} from "@niho-finance/importers";
import { date, defineOperation, text, yen, type Part } from "../operation";

const ACCOUNT_TYPES = ["ordinary", "checking", "savings"] as const;
const account = z.strictObject({
  bankCode: text.describe("金融機関コード（4 桁）"),
  bankKana: text.optional(),
  branchCode: text.describe("支店コード（3 桁）"),
  branchKana: text.optional(),
  accountType: z.enum(ACCOUNT_TYPES),
  accountNumber: text.describe("口座番号（7 桁）"),
  holderKana: text.describe("口座名義（半角カナ）"),
});
const base64 = z.base64({ error: "ファイルの中身は Base64 で指定してください" });

const write = defineOperation({
  name: "write-transfer",
  title: "総合振込・給与振込・賞与振込のファイルを作る",
  input: z.strictObject({
    kind: z.enum(ZENGIN_TRANSFER_KINDS).describe("general: 総合、payroll: 給与、bonus: 賞与"),
    transferDate: date.describe("振込指定日"),
    sender: account.extend({ clientCode: text.describe("委託者コード（10 桁）") }),
    transfers: z.array(z.strictObject({ recipient: account, amount: yen })),
  }),
  run(input) {
    const file = writeZenginTransfer(input);
    return {
      result: {
        fileBase64: file.toString("base64"),
        count: input.transfers.length,
        total: input.transfers.reduce((sum, row) => sum + row.amount, 0n),
      },
    };
  },
});

const ACCOUNT_KINDS: Readonly<Record<string, string>> = {
  "1": "ordinary",
  "2": "checking",
  "4": "savings",
};
/** 0-based cells of the header record. */
const HEADER = { bank: 6, branch: 8, type: 11, number: 12 } as const;

const read = defineOperation({
  name: "read-statement",
  title: "入出金取引明細のファイルを読む",
  input: z.strictObject({ fileBase64: base64 }),
  run({ fileBase64 }) {
    const { table, encoding } = readStatementTable(Buffer.from(fileBase64, "base64"));
    if (detectCsvFormat(table) !== "gmo_aozora_zengin")
      throw new RangeError("全銀形式の入出金取引明細ではありません");
    return {
      result: {
        encoding,
        accounts: zenginAccountTables(table).map((rows) => {
          const header = rows.find((row) => row[0]?.trim() === "1") ?? [];
          const cell = (index: number) => header[index]?.trim() ?? "";
          const statement = parseStatement({ table: rows, format: "gmo_aozora_zengin" });
          return {
            account: {
              bankCode: cell(HEADER.bank),
              branchCode: cell(HEADER.branch),
              accountType: ACCOUNT_KINDS[cell(HEADER.type)] ?? null,
              accountNumber: cell(HEADER.number),
            },
            period: statement.period,
            openingBalance: statement.openingBalance,
            closingBalance: statement.closingBalance,
            transactions: statement.rows.map((row) => ({
              id: row.externalId,
              date: row.txnDate,
              valueDate: row.valueDate ?? null,
              amount: row.amount,
              balanceAfter: row.balanceAfter ?? null,
              category: row.category ?? null,
              description: row.descriptionRaw,
              counterparty: row.counterpartyRaw ?? null,
            })),
            failures: statement.failures.map(({ rowNumber, reason }) => ({ rowNumber, reason })),
            warnings: statement.warnings,
          };
        }),
      },
    };
  },
});

export const zenginPart: Part = {
  name: "zengin",
  title: "全銀形式のファイル",
  version: "1.0.0",
  operations: [write, read],
  periods: [],
};
