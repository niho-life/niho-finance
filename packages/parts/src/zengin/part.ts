import { z } from "zod";
import {
  detectCsvFormat,
  parseStatement,
  readStatementTable,
  writeZenginTransfer,
  ZENGIN_TRANSFER_KINDS,
  zenginAccountTables,
} from "@niho-finance/importers";
import { InputError, date, defineOperation, text, yen, type Part } from "../operation";

const ACCOUNT_TYPES = ["ordinary", "checking", "savings"] as const;
const kana = text.regex(/^[0-9A-Z .()\-ｦ-ﾟ]+$/, "全銀形式の半角文字で指定してください");
const account = z.strictObject({
  bankCode: text
    .regex(/^\d{4}$/, "半角数字 4 桁で指定してください")
    .describe("金融機関コード（4 桁）"),
  bankKana: z.union([kana.max(15), z.literal("")]).optional(),
  branchCode: text
    .regex(/^\d{3}$/, "半角数字 3 桁で指定してください")
    .describe("支店コード（3 桁）"),
  branchKana: z.union([kana.max(15), z.literal("")]).optional(),
  accountType: z.enum(ACCOUNT_TYPES),
  accountNumber: text
    .regex(/^\d{7}$/, "半角数字 7 桁で指定してください")
    .describe("口座番号（7 桁）"),
  holderKana: kana.max(30).describe("口座名義（半角カナ）"),
});
const base64 = z.base64({ error: "ファイルの中身は Base64 で指定してください" });

const write = defineOperation({
  name: "write-transfer",
  title: "総合振込・給与振込・賞与振込のファイルを作る",
  input: z.strictObject({
    kind: z.enum(ZENGIN_TRANSFER_KINDS).describe("general: 総合、payroll: 給与、bonus: 賞与"),
    transferDate: date.describe("振込指定日"),
    sender: account.extend({
      holderKana: kana.max(40),
      accountType: z.enum(["ordinary", "checking"]),
      clientCode: text
        .regex(/^\d{10}$/, "半角数字 10 桁で指定してください")
        .describe("委託者コード（10 桁）"),
    }),
    transfers: z
      .array(
        z.strictObject({
          recipient: account,
          amount: yen.refine(
            (value) => value > 0n && value <= 9999999999n,
            "振込額は 1 円以上、10 桁以内で指定してください",
          ),
        }),
      )
      .min(1)
      .max(999999),
  }),
  run(input) {
    const total = input.transfers.reduce((sum, row) => sum + row.amount, 0n);
    if (total > 999999999999n)
      throw new InputError("振込総額は 12 桁以内で指定してください", "transfers");
    if (input.kind !== "general") {
      const index = input.transfers.findIndex((row) => row.recipient.accountType === "savings");
      if (index >= 0)
        throw new InputError(
          "振込先は普通・当座口座を選んでください",
          `transfers.${index}.recipient.accountType`,
        );
    }
    const file = writeZenginTransfer(input);
    return {
      result: {
        fileBase64: file.toString("base64"),
        count: input.transfers.length,
        total,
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
      throw new InputError("全銀形式の入出金取引明細ではありません", "fileBase64");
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
