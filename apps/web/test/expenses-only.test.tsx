// Requires features: expenses journal-export
import "./support/feature-mocks";
import { vi } from "vitest";
import { expenses as ui } from "@/features/expenses";
import { journalExport } from "@/features/journal-export";
import { expenses as db } from "../../../packages/db/src/features/expenses";
import { checkEntrances } from "./support/feature-entrances";

vi.mock("@/features", () => ({
  get features() {
    return [ui, journalExport];
  },
}));
vi.mock("../../../packages/db/src/features", () => ({
  get features() {
    return [db];
  },
}));

checkEntrances(
  "expenses",
  "経費・支払",
  "/expenses",
  ["payables", "expenseRequests", "preapproval"],
  {
    key: "deadline:example",
    kind: "deadline",
    category: "deadline",
    date: "2026-01-01",
    status: "未完了",
    title: "契約の更新予告",
    label: "契約を開く",
    href: "/payables/contracts/example/notice",
  },
);
