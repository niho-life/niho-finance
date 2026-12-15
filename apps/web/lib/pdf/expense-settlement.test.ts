import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { renderExpenseSettlementPdf } from "./expense-settlement";

describe("expense settlement PDF", () => {
  it("renders totals and places receipt images on later pages", async () => {
    const image = await sharp({
      create: { width: 20, height: 12, channels: 3, background: "white" },
    })
      .jpeg()
      .toBuffer();
    const bytes = await renderExpenseSettlementPdf(
      {
        name: "架空 利用者",
        paidOn: "2026-12-12",
        total: 1100n,
        lines: [
          {
            spentOn: "2026-12-11",
            amount: 1100n,
            description: "架空の訪問",
            document: null,
            transport: {
              departure: "架空駅",
              arrival: "例示駅",
              direction: "round_trip",
              oneWayFare: "550",
              purpose: "架空の訪問",
            },
          },
        ],
      },
      [{ filename: "2026-12-11", bytes: image }],
    );
    const pdf = Buffer.from(bytes).toString("latin1");
    expect(pdf.startsWith("%PDF")).toBe(true);
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2);
    expect(pdf).toContain("/Subtype /Image");
  });
});
