import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { writeZenginTransfer } from "../src";

const sender = {
  clientCode: "0123456789",
  bankCode: "9998",
  branchCode: "999",
  accountType: "ordinary",
  accountNumber: "0001234",
  holderKana: "ﾃｽﾄｲﾗｲﾆﾝ",
} as const;
const recipient = {
  bankCode: "9997",
  branchCode: "998",
  accountType: "checking",
  accountNumber: "0000001",
  holderKana: "ｶｸｳｳｹﾄﾘﾆﾝ",
} as const;
const input = {
  transferDate: "2028-12-31",
  sender,
  transfers: [{ recipient, amount: 12_345n }],
} as const;

describe("Zengin bank transfer files", () => {
  it("matches the fixed-length record and half-width kana bytes", () => {
    const fixture = readFileSync(new URL("./fixtures/zengin/general.hex", import.meta.url), "utf8");
    expect(writeZenginTransfer({ ...input, kind: "general" })).toEqual(
      Buffer.from(fixture.replace(/\s/g, ""), "hex"),
    );
  });

  it.each([
    ["payroll", "11"],
    ["bonus", "12"],
  ] as const)("uses the %s header and totals", (kind, code) => {
    const bytes = writeZenginTransfer({
      ...input,
      kind,
      transfers: [...input.transfers, { recipient, amount: 105n }],
    });
    expect(bytes.subarray(0, 4).toString()).toBe(`1${code}0`);
    expect(bytes.subarray(3 * 122, 3 * 122 + 19).toString()).toBe("8000002000000012450");
    expect(bytes).toHaveLength(5 * 122);
  });

  it("refuses non-Zengin names and overflowing yen fields", () => {
    expect(() =>
      writeZenginTransfer({
        ...input,
        kind: "general",
        transfers: [{ recipient: { ...recipient, holderKana: "架空名義" }, amount: 1n }],
      }),
    ).toThrow("口座名義");
    expect(() =>
      writeZenginTransfer({
        ...input,
        kind: "general",
        transfers: [{ recipient, amount: 10_000_000_000n }],
      }),
    ).toThrow("上限");
  });
});
