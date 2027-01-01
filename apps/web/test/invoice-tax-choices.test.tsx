// @vitest-environment jsdom
import type { InvoiceFormOptions } from "@niho-finance/db";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  blankEditorLine,
  InvoiceLinesEditor,
} from "../app/(app)/invoices/_components/invoice-lines";
import { IssueRequestForm } from "../app/me/issue-requests/request-form";

vi.mock("../app/me/issue-requests/actions", () => ({
  createIssueRequestAction: vi.fn(),
  saveIssueRequestAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

/** The 税区分 a line offers, as a form of the date draws it. */
function choices(form: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(form));
  const options = [...host.querySelectorAll('select[id$="-tax"] option')].map(
    (option) => option.textContent,
  );
  act(() => root.unmount());
  vi.unstubAllGlobals();
  return options;
}

it("offers 1% on a line of a document from 2027-04-01, and keeps one already chosen", () => {
  const taxCategories = [
    { code: "sales_10", name: "課税売上 10%", isActive: true },
    { code: "sales_1r", name: "課税売上 1%（飲食料品）", isActive: true },
  ] as InvoiceFormOptions["taxCategories"];
  const line = (taxDate: string, code: string) =>
    choices(
      <InvoiceLinesEditor
        idPrefix="form"
        lines={[blankEditorLine("line", code)]}
        onLinesChange={() => {}}
        parsed={[null]}
        taxCategories={taxCategories}
        taxDate={taxDate}
        pricesIncludeTax={false}
        withDate
        fieldError={() => undefined}
        ruleProblems={new Map()}
      />,
    );
  expect(line("2027-03-31", "sales_10")).toEqual(["課税売上 10%"]);
  expect(line("2027-04-01", "sales_10")).toHaveLength(2);
  expect(line("2027-03-31", "sales_1r")).toHaveLength(2);
});

it("offers the same rates in an issue request by its date", () => {
  const request = (today: "2027-03-31" | "2027-04-01") =>
    choices(
      <IssueRequestForm type="invoice" choices={{ partners: [], sources: [] }} today={today} />,
    );
  expect(request("2027-03-31")).toEqual(["10%", "8%（軽減）", "非課税", "不課税", "輸出免税"]);
  expect(request("2027-04-01")).toEqual([
    "10%",
    "8%（軽減）",
    "1%（軽減）",
    "非課税",
    "不課税",
    "輸出免税",
  ]);
});
