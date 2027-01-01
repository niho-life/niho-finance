// Requires features: customers
import { expect, it } from "vitest";
import { customerUrl, selectDeal, dealMonth, dueColor, dueChoices } from "@/app/customers/view";

it("案件の指定と予定の案件を優先し、進行中が一つなら選ぶ", () => {
  const deals = [
    { id: "a", stage: { kind: "open" } },
    { id: "b", stage: { kind: "hold" } },
  ];
  expect(selectDeal(deals)).toBe("a");
  expect(selectDeal(deals, "b", "a")).toBe("b");
  expect(selectDeal(deals, undefined, "b")).toBe("b");
  expect(selectDeal(deals, "none")).toBe("");
  expect(selectDeal([...deals, { id: "c", stage: { kind: "open" } }])).toBe("");
});
it("検索条件を保ち、全員の指定は空の値で送る", () => {
  expect(customerUrl("/customers", { assigneeId: "", limit: 100 })).toBe(
    "/customers?assigneeId=&limit=100",
  );
  expect(customerUrl("/customers/list", { q: "A & B", kind: "company", page: 2 })).toBe(
    "/customers/list?q=A+%26+B&kind=company&page=2",
  );
  expect(dealMonth("lost", undefined, "2027-01-01")).toBe("2027-01");
  expect(dealMonth("won", "2026-12", "2027-01-01")).toBe("2026-12");
  expect(dealMonth("open", "2026-12", "2027-01-01")).toBeUndefined();
});
it("期日を過ぎた札だけ赤くし、土日も日数どおりに選ぶ", () => {
  expect(dueColor("2027-01-01", "2027-01-02")).toBe("text-danger");
  expect(dueColor("2027-01-02", "2027-01-02")).toBe("text-text");
  expect(dueColor(undefined, "2027-01-02")).toBe("text-text");
  expect(dueChoices("2027-01-01").map(([, date]) => date)).toEqual([
    "2027-01-02",
    "2027-01-04",
    "2027-01-08",
    "2027-02-01",
  ]);
});
