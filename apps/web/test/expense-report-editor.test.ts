import { describe, expect, it } from "vitest";
import { missingExpenseEvidenceCount } from "../app/me/expenses/report-editor";

describe("expense report evidence notice", () => {
  it("counts only lines without a saved or newly selected receipt", () => {
    expect(
      missingExpenseEvidenceCount([
        { documentId: "fictional-document" },
        { receipt: {} as File },
        {},
        { documentId: null },
      ]),
    ).toBe(2);
  });
});
