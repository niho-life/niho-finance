import { describe, expect, it } from "vitest";
import { normalizePayerName, statementPayerName } from "../src/partner-payer-names";
import { matchesDepositPartner } from "../src/statement-deposits";

describe("payer identity", () => {
  it.each([
    "カ）ｶｸｳ",
    "（カ）かくう",
    "カクウ（カ",
    "カクウカ）",
    "（同カクウ",
    "カクウ（カ）",
    "株式会社カクウ",
    "カクウカブシキガイシャ",
    "ユ）カクウ",
    "カクウ有限会社",
    "ド）カクウ",
    "カクウ合同会社",
    "カクウ（同",
    "イ）カクウ",
    "シャ）カクウ",
    "カクウ（シャ",
  ])("removes legal forms in %s", (name) => {
    expect(normalizePayerName(name)).toBe("カクウ");
  });
  it("normalizes mixed scripts and ignores short names", () => {
    expect(normalizePayerName("Ａｂ ・きゃー ﾂ")).toBe("abキヤツ");
    for (const name of ["", "ー", "カ）", "株式会社ア", "（同）", "Ａ"])
      expect(normalizePayerName(name)).toBe("");
  });
  it.each(["ｶ）ｶｸｳﾞｰ", "ＡＢＣ 123.「カ」・&/,-", "カ".repeat(48)])(
    "accepts bank names %s",
    (name) => {
      expect(statementPayerName({ counterparty: null, description: "振込：" + name })).toBe(name);
    },
  );
  it.each(["架空", "かくう", "abc", "カクウ１２３４", "カ".repeat(49), "カクウ！"])(
    "rejects descriptions %s",
    (name) => {
      expect(statementPayerName({ counterparty: null, description: "入金：" + name })).toBeNull();
    },
  );
  it("keeps exact counterparty and description matches without learning free text", () => {
    const line = { counterparty: " ＡＢＣ ", description: "振込入金：架空 商店" };
    expect(matchesDepositPartner(line, "abc")).toBe(true);
    expect(
      matchesDepositPartner({ counterparty: null, description: "フリコミ 架空商店" }, "架空商店"),
    ).toBe(true);
    expect(matchesDepositPartner(line, "架空商店")).toBe(true);
    expect(statementPayerName({ ...line, counterparty: null })).toBeNull();
    expect(statementPayerName({ ...line, counterparty: "架空 商店" })).toBe("架空 商店");
    expect(statementPayerName({ ...line, counterparty: "架空１２３４" })).toBeNull();
    expect(statementPayerName({ counterparty: null, description: "自由記述" })).toBeNull();
  });
});
