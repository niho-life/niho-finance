import { expect, it } from "vitest";
import { CHART_TEMPLATE, matchesAccountSearch } from "../src";

it.each([
  ["切手", ["5320"]],
  ["駐車場", ["5300", "5360"]],
  ["名刺", ["5330", "5350"]],
  ["コピー用紙代", ["5330"]],
  ["きって", []],
  ["ｺｰﾋｰ", ["5370"]],
  ["ｗｉ－ｆｉ", ["5320"]],
])("使い道で科目を検索する %s", (query, codes) => {
  expect(
    CHART_TEMPLATE.filter((account) => matchesAccountSearch(account, null, query))
      .map((account) => account.code)
      .sort(),
  ).toEqual(codes);
});
