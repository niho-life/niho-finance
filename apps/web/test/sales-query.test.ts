import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import InvoicesPage from "../app/(app)/invoices/page";
import RecurringPage from "../app/(app)/invoices/recurring/page";
import ReceivablesPage from "../app/(app)/receivables/page";
import { listContext, listHref } from "../app/(app)/invoices/_components/list-query";
import { InvoiceDepositEmptyActions } from "../app/(app)/receivables/deposit-list";
import { parseSalesQuery, reviewedSaleIds, salesHref, salesPeriod } from "@/lib/sales-query";

const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));

describe("売上・請求の URL", () => {
  it("keeps the invoice index filters and the raw legacy sent condition", async () => {
    await InvoicesPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({
        type: "quote",
        status: "sent",
        partner: "fictional-partner",
        q: "2027-0001",
        page: "3",
      }),
    });
    expect(redirect).toHaveBeenLastCalledWith(
      "/sales?queue=all&type=quote&period=all&q=2027-0001&partner=fictional-partner&status=sent&page=3",
    );
    await InvoicesPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
    expect(redirect).toHaveBeenLastCalledWith(
      "/sales?queue=all&type=invoice&period=all&status=active",
    );
  });

  it("moves receivables queue and statement conditions to the new screen", async () => {
    await ReceivablesPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({
        tab: "statements",
        target: "invoice-1",
        view: "partial",
        page: "2",
      }),
    });
    expect(redirect).toHaveBeenLastCalledWith(
      "/sales?queue=receivable&type=invoice&period=all&tab=statements&target=invoice-1&view=partial&page=2",
    );
    await ReceivablesPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({ status: "late" }),
    });
    expect(redirect).toHaveBeenLastCalledWith("/sales?queue=overdue&type=invoice&period=all");
  });

  it("round trips list context from an invoice detail and supports old bookmarked details", () => {
    const filters = "queue=overdue&type=invoice&period=month&q=sample&page=2";
    expect(listHref(listContext(`${filters}&unexpected=x`))).toBe(`/sales?${filters}`);
    expect(listHref("type=delivery&status=void")).toBe(
      "/sales?queue=all&type=delivery&period=all&status=void",
    );
    expect(salesHref(parseSalesQuery({ queue: "bad", page: "-1", target: "../bad" }))).toBe(
      "/sales?queue=receivable&type=invoice",
    );
    expect(listHref(undefined)).toBe("/sales");
  });

  it("uses each document tab's queue and preserves recurring filters on return", async () => {
    expect(parseSalesQuery({ type: "quote", queue: "receivable" }).queue).toBe("awaiting-reply");
    expect(parseSalesQuery({ type: "delivery" }).queue).toBe("awaiting-invoice");
    expect(parseSalesQuery({ type: "advance" }).queue).toBe("remaining");
    expect(parseSalesQuery({ type: "advance", queue: "receivable" }).queue).toBe("receivable");
    expect(parseSalesQuery({ type: "receipt" }).queue).toBe("all");
    expect(parseSalesQuery({ type: "all" }).type).toBe("invoice");
    const filter = "queue=paused&type=recurring&period=month&q=sample&page=2";
    expect(listHref(filter)).toBe(`/sales?${filter}`);
    await RecurringPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) });
    expect(redirect).toHaveBeenLastCalledWith("/sales?queue=active&type=recurring&period=all");
  });

  it("selects date-only reporting periods, including the previous year and leap day", () => {
    expect(salesPeriod("previous", "2027-01-01", null)).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(salesPeriod("previous", "2028-03-01", null)).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
    expect(
      salesPeriod("fiscal", "2027-01-01", { startDate: "2026-04-01", endDate: "2027-03-31" }),
    ).toEqual({ from: "2026-04-01", to: "2027-03-31" });
  });

  it("preserves checked order and enforces the 50-document selection even on a direct URL", () => {
    expect(reviewedSaleIds(["second", "first", "second"])).toEqual(["second", "first"]);
    expect(reviewedSaleIds(["first", "../bad"])).toEqual([]);
    const fifty = Array.from({ length: 50 }, (_, index) => `doc-${index}`);
    expect(reviewedSaleIds(fifty)).toEqual(fifty);
    expect(reviewedSaleIds([...fifty, "overflow"])).toEqual([]);
  });

  it("offers invoice and reminder actions when no deposit statement matches", () => {
    const html = renderToStaticMarkup(
      createElement(InvoiceDepositEmptyActions, {
        target: "fictional-invoice",
        canRemind: true,
        query: parseSalesQuery({
          queue: "overdue",
          tab: "statements",
          target: "fictional-invoice",
        }),
      }),
    );
    expect(html).toContain("請求書を開く");
    expect(html).toContain("催促のメールを送る");
    expect(html).toContain("#invoice-sending");
  });

  it("does not offer a reminder before an invoice is overdue", () => {
    const html = renderToStaticMarkup(
      createElement(InvoiceDepositEmptyActions, {
        target: "fictional-invoice",
        canRemind: false,
        query: parseSalesQuery({
          queue: "receivable",
          tab: "statements",
          target: "fictional-invoice",
        }),
      }),
    );
    expect(html).toContain("請求書を開く");
    expect(html).not.toContain("催促のメールを送る");
    expect(html).not.toContain("#invoice-sending");
  });
});
