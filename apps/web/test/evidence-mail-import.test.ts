import { describe, expect, it } from "vitest";
import { evidenceMailDomains } from "../lib/evidence-mail/domains";
import { isInlineDecorativeImage } from "../lib/evidence-mail/import";

describe("mail receipt attachments", () => {
  it("recognizes related inline images, which the combined reader now keeps for classification", () => {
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

  it("recognizes inline images when the parser omits related metadata", () => {
    expect(isInlineDecorativeImage({ mime: "image/png", disposition: "inline" })).toBe(true);
  });
});

describe("original links in evidence mail", () => {
  it("returns only host names across the text and HTML, without opening the links", () => {
    const result = evidenceMailDomains(
      "billing@sender.example",
      "https://sender.example/dl?token=example https://partner.example/path。",
      '<a href="https://sender.example@other.example/receipt">原本</a>',
    );
    expect(result).toEqual({
      senderDomain: "sender.example",
      linkDomains: ["sender.example", "partner.example", "other.example"],
    });
  });
});
