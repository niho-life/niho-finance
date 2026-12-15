import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { LedgerViewPdf } from "@/app/(app)/reports/_pdf/ledger-view";
import { renderPdf } from "@/lib/pdf/render";

describe("balance confirmation", () => {
  it("renders a statement with a counterparty, date, breakdown and amount", async () => {
    const result = await renderPdf(
      createElement(LedgerViewPdf, {
        title: "残高確認書",
        header: {
          company: "架空株式会社",
          periodLabel: "2027/02/12 現在",
          subtitle: "架空商会 様 · 売掛金・未収",
        },
        rows: [
          ["内容", "発生日", "期日", "残高"],
          ["架空の請求書", "2026/11/05", "2026/11/10", 700n],
          ["合計", "", "", 700n],
        ],
        numeric: [3],
        totals: [2],
      }),
    );
    expect(Buffer.from(result).subarray(0, 5).toString()).toBe("%PDF-");
    expect(result.byteLength).toBeGreaterThan(1000);
  });
});
