import { expect, it } from "vitest";
import { runOperation } from "../src/operation";
import { zenginPart } from "../src/zengin/part";

const account = {
  bankCode: "9998",
  branchCode: "999",
  accountType: "ordinary",
  accountNumber: "0001234",
  holderKana: "ﾃｽﾄｲﾗｲﾆﾝ",
};
const transfer = {
  kind: "payroll",
  transferDate: "2026-10-30",
  sender: { ...account, clientCode: "0123456789" },
  transfers: [
    { recipient: account, amount: 200_000 },
    { recipient: account, amount: 150_000 },
  ],
};
const row = (...cells: string[]) => cells.map((cell) => `"${cell}"`).join(",");
const encode = (...rows: string[]) => Buffer.from(rows.join("\r\n")).toString("base64");

it("writes a file with one record of 120 bytes for each transfer", () => {
  const output = runOperation(zenginPart, "write-transfer", transfer);
  expect(output).toMatchObject({ result: { count: 2, total: 350_000 } });
  const { fileBase64 } = (output as unknown as { result: { fileBase64: string } }).result;
  const file = Buffer.from(fileBase64, "base64");
  expect(file).toHaveLength(5 * 122);
  expect(file.subarray(0, 3).toString()).toBe("111");
});

it("refuses a name the bank cannot read", () => {
  expect(
    runOperation(zenginPart, "write-transfer", {
      ...transfer,
      transfers: [
        transfer.transfers[0],
        { recipient: { ...account, holderKana: "架空" }, amount: 1 },
      ],
    }),
  ).toMatchObject({
    error: { code: "INVALID_INPUT", errors: [{ field: "transfers.1.recipient.holderKana" }] },
  });
});

it("refuses a file that is not a statement of the 全銀 form", () => {
  expect(
    runOperation(zenginPart, "read-statement", {
      fileBase64: encode(row("日付", "摘要", "金額"), row("2026-10-01", "入金", "100")),
    }),
  ).toMatchObject({ error: { code: "INVALID_INPUT" } });
  expect(runOperation(zenginPart, "read-statement", { fileBase64: "***" })).toMatchObject({
    error: { errors: [{ field: "fileBase64" }] },
  });
});
