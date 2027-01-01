// Requires features: payroll journal-export
import "./support/feature-mocks";
import { vi } from "vitest";
import { payroll as ui } from "@/features/payroll";
import { journalExport } from "@/features/journal-export";
import { payroll as db } from "../../../packages/db/src/features/payroll";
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

checkEntrances("payroll", "給与", "/payroll", ["payroll"], {
  key: "deadline:example",
  kind: "deadline",
  category: "deadline",
  date: "2026-01-01",
  status: "未完了",
  title: "給与支払事務所等の開設届出書",
  label: "完了にする",
  calendarId: "example",
});
