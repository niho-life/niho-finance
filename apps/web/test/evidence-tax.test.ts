import { describe, expect, it } from "vitest";
import { expenseTaxCategory, selectedEvidenceTax, type TaxSource } from "@/lib/evidence-tax";

const overseas = selectedEvidenceTax({
  registrationNumberPresent: false,
  taxCategoryCode: "purchase_out",
});
const registered = selectedEvidenceTax({
  registrationNumberPresent: true,
  taxCategoryCode: "purchase_10",
});
const unregistered = selectedEvidenceTax({
  registrationNumberPresent: false,
  taxCategoryCode: null,
});

function tax(source: TaxSource, options: Partial<Parameters<typeof expenseTaxCategory>[0]> = {}) {
  return expenseTaxCategory({
    exempt: false,
    byHand: null,
    source,
    defaults: undefined,
    fallback: "purchase_10",
    ...options,
  });
}

describe("税区分 of an expense form", () => {
  it("drops the proposal of a document when another one is chosen or it is removed", () => {
    expect(tax({ evidence: overseas })).toBe("purchase_out");
    expect(tax({ evidence: registered })).toBe("purchase_10");
    expect(tax({ evidence: registered }, { defaults: "purchase_8" })).toBe("purchase_8");
    expect(tax({})).toBe("purchase_10");
  });

  it("puts the document's proposal before the defaults and the saved value", () => {
    expect(tax({ evidence: overseas }, { defaults: "purchase_10" })).toBe("purchase_out");
    expect(tax({ own: "purchase_8", evidence: overseas })).toBe("purchase_out");
    expect(tax({ own: "purchase_8", evidence: registered }, { defaults: "purchase_10" })).toBe(
      "purchase_8",
    );
  });

  it("never replaces what the person chose", () => {
    expect(tax({ evidence: overseas }, { byHand: "purchase_10" })).toBe("purchase_10");
    expect(tax({ evidence: registered }, { byHand: "purchase_exempt" })).toBe("purchase_exempt");
  });

  it("uses the category without an invoice for a document without a number", () => {
    const code = tax({ evidence: unregistered }, { defaults: "purchase_10" });
    expect(code).not.toBe("purchase_10");
    expect(tax({ evidence: registered }, { defaults: "purchase_10" })).toBe("purchase_10");
  });

  it("keeps the account's default first in an exempt year", () => {
    expect(tax({ evidence: overseas }, { exempt: true, defaults: "purchase_exempt" })).toBe(
      "purchase_exempt",
    );
    expect(tax({ evidence: overseas }, { exempt: true })).toBe("purchase_out");
  });
});
