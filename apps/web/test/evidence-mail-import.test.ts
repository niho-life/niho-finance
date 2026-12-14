import { describe, expect, it } from "vitest";
import { isInlineDecorativeImage } from "../lib/evidence-mail/import";

describe("mail receipt attachments", () => {
  it("keeps inline PDFs as evidence while skipping related inline images", () => {
    expect(
      isInlineDecorativeImage({
        mime: "application/pdf",
        related: true,
        disposition: "inline",
      }),
    ).toBe(false);
    expect(
      isInlineDecorativeImage({ mime: "image/png", related: true, disposition: "inline" }),
    ).toBe(true);
  });

  it("keeps ordinary image attachments", () => {
    expect(
      isInlineDecorativeImage({ mime: "image/jpeg", related: false, disposition: "attachment" }),
    ).toBe(false);
  });

  it("skips inline images when the parser omits related metadata", () => {
    expect(isInlineDecorativeImage({ mime: "image/png", disposition: "inline" })).toBe(true);
  });
});
