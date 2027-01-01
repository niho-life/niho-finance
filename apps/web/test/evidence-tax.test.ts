import { describe, expect, it } from "vitest";
import {
  bookedTaxCategory,
  expenseTaxCategory,
  selectedEvidenceTax,
  type TaxSource,
} from "@/lib/evidence-tax";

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
    source,
    defaults: undefined,
    fallback: "purchase_10",
    date: "2027-03-31",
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

  it("puts what the person chose first", () => {
    expect(tax({ byHand: "purchase_exempt", evidence: overseas })).toBe("purchase_exempt");
    expect(tax({ byHand: "purchase_exempt", evidence: registered })).toBe("purchase_exempt");
    expect(tax({ byHand: "purchase_out", own: "purchase_8r" }, { defaults: "purchase_10" })).toBe(
      "purchase_out",
    );
  });

  it("books a choice as 「インボイスなし」 only while the document has no number", () => {
    for (const byHand of ["purchase_10", "purchase_8r"]) {
      expect(tax({ byHand, evidence: unregistered })).toBe(`${byHand}_ni`);
      expect(tax({ byHand, evidence: overseas })).toBe(`${byHand}_ni`);
      expect(tax({ byHand, evidence: registered })).toBe(byHand);
      expect(tax({ byHand })).toBe(byHand);
    }
  });

  it("uses the category without an invoice for a document without a number", () => {
    expect(tax({ evidence: unregistered }, { defaults: "purchase_10" })).toBe("purchase_10_ni");
    expect(tax({ evidence: registered }, { defaults: "purchase_10" })).toBe("purchase_10");
  });

  it("keeps the account's default first in an exempt year", () => {
    expect(tax({ evidence: overseas }, { exempt: true, defaults: "purchase_exempt" })).toBe(
      "purchase_exempt",
    );
  });

  it("lets no document change the category in an exempt year", () => {
    const exempt = { exempt: true };
    for (const evidence of [unregistered, overseas]) {
      expect(tax({ evidence }, { ...exempt, defaults: "purchase_10" })).toBe("purchase_10");
      expect(tax({ evidence }, exempt)).toBe("purchase_10");
      expect(bookedTaxCategory("purchase_8r", { ...exempt, evidence })).toBe("purchase_8r");
      // A waiting expense keeps the category it was saved with.
      expect(
        tax(
          { own: "purchase_8r", evidence },
          { ...exempt, resumed: true, defaults: "purchase_10" },
        ),
      ).toBe("purchase_8r");
    }
  });

  it("reads the defaults on the date of the transaction", () => {
    const on = (date: string, source: TaxSource = {}, more = {}) =>
      tax(source, { date, defaults: "purchase_8r", accountCode: "5330", ...more });
    expect(on("2027-03-31")).toBe("purchase_8r");
    expect(on("2027-04-01")).toBe("purchase_1r");
    expect(on("2029-04-01", {}, { defaults: "purchase_1r" })).toBe("purchase_8r");
    expect(on("2027-04-01", { evidence: unregistered })).toBe("purchase_1r_ni");
    expect(on("2027-04-01", {}, { accountCode: "5420" })).toBe("purchase_8r");
    expect(on("2027-05-01", {}, { defaultsOrigin: "2027-04-10" })).toBe("purchase_8r");
    expect(on("2027-05-01", {}, { defaultsOrigin: "2027-03-10" })).toBe("purchase_1r");
  });

  it("keeps what was chosen and what the document says on any date", () => {
    const date = "2027-04-01";
    expect(tax({ byHand: "purchase_8r" }, { date })).toBe("purchase_8r");
    expect(tax({ byHand: "purchase_1r" }, { date: "2027-03-31" })).toBe("purchase_1r");
    expect(tax({ own: "purchase_8r" }, { date })).toBe("purchase_8r");
    expect(tax({ own: "purchase_8r", ownByDefault: true }, { date })).toBe("purchase_1r");
    const atEight = selectedEvidenceTax({
      registrationNumberPresent: true,
      taxCategoryCode: "purchase_8r",
    });
    expect(tax({ evidence: atEight }, { date, defaults: "purchase_8r" })).toBe("purchase_8r");
  });
});
