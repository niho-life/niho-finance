// Requires features: books invoicing
import { expect, it, vi } from "vitest";
import { books } from "@/features/books";
import { invoicing } from "@/features/invoicing";
import { wizardSteps } from "@/app/setup/steps";

const selected = vi.hoisted(() => ({ books: false }));
vi.mock("@/features", () => ({
  get features() {
    return selected.books ? [invoicing, books] : [invoicing];
  },
}));

it("帳簿の宣言が無いときは消費税と口座だけを足す", () => {
  selected.books = false;
  expect(wizardSteps().map((item) => item.step)).toEqual([
    "company",
    "fiscal_year",
    "wallets",
    "complete",
  ]);
});

it("帳簿の宣言があるときは勘定科目と開始仕訳を従来の位置に足す", () => {
  selected.books = true;
  expect(wizardSteps().map((item) => item.step)).toEqual([
    "company",
    "fiscal_year",
    "accounts",
    "wallets",
    "opening",
    "complete",
  ]);
});
