import { describe, expect, it } from "vitest";
import {
  expenseQueueContextQuery,
  expenseQueueFilters,
  expenseQueueHref,
  expenseQueueQuery,
  legacyExpenseQueueHref,
} from "../app/(app)/expenses/_lib/queue";
import { listHref } from "../app/(app)/entries/_components/list-query";

describe("経費・支払キューの URL", () => {
  it("defaults to recorded expenses and accepts only known filter values", () => {
    expect(expenseQueueFilters({})).toEqual({
      queue: "recorded",
      query: "",
      method: "",
      period: "year",
      page: 1,
      partner: "",
      payments: 20,
    });
    expect(
      expenseQueueFilters({ queue: "invalid", method: "invalid", period: "invalid", page: "0" }),
    ).toMatchObject({ queue: "recorded", method: "", period: "year", page: 1 });
  });

  it("keeps the selected queue and filters in links", () => {
    const filters = expenseQueueFilters({
      queue: "due",
      q: "架空 商店",
      method: "cash",
      period: "all",
      partner: "partner-1",
      page: "2",
    });
    expect(expenseQueueQuery(filters)).toBe(
      "queue=due&q=%E6%9E%B6%E7%A9%BA+%E5%95%86%E5%BA%97&method=cash&period=all&partner=partner-1",
    );
    expect(expenseQueueQuery(filters, { page: 2 })).toBe(
      "queue=due&q=%E6%9E%B6%E7%A9%BA+%E5%95%86%E5%BA%97&method=cash&period=all&partner=partner-1&page=2",
    );
    expect(expenseQueueHref(filters, "recorded")).toBe(
      "/expenses?q=%E6%9E%B6%E7%A9%BA+%E5%95%86%E5%BA%97&method=cash&period=all&partner=partner-1",
    );
    expect(expenseQueueContextQuery(filters)).toBe(
      "queue=due&q=%E6%9E%B6%E7%A9%BA+%E5%95%86%E5%BA%97&method=cash&period=all&partner=partner-1&page=2",
    );
    expect(listHref("account=5400&q=sample")).toBe("/entries?account=5400&q=sample");
    expect(listHref("queue=recorded&partner=partner-1&page=2")).toBe(
      "/expenses?queue=recorded&partner=partner-1&page=2",
    );
  });

  it("maps old expense tabs to the matching unified queue", () => {
    expect(legacyExpenseQueueHref({})).toBeNull();
    expect(
      legacyExpenseQueueHref({ tab: "claims", q: "sample", partner: "partner-1", page: "2" }),
    ).toBe("/expenses?queue=claims&q=sample&partner=partner-1&page=2");
    expect(legacyExpenseQueueHref({ tab: "payables", period: "all" })).toBe(
      "/expenses?queue=due&period=all",
    );
    expect(legacyExpenseQueueHref({ payments: "40" })).toBe("/expenses?queue=claims&payments=40");
    expect(legacyExpenseQueueHref({ queue: "recorded", tab: "claims" })).toBeNull();
  });
});
