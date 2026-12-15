import { describe, expect, it } from "vitest";
import { nextExpenseReportStatus } from "../src/expense-reports";

describe("expense report transitions", () => {
  const author = { requester: true, approver: false, accounting: false };
  const reviewer = { requester: false, approver: true, accounting: false };
  const proxy = { requester: true, approver: false, accounting: true };

  it("permits draft, returned and proxy submissions before approval", () => {
    expect(nextExpenseReportStatus("draft", "submit", author)).toBe("pending");
    expect(nextExpenseReportStatus("returned", "submit", proxy)).toBe("pending");
    expect(nextExpenseReportStatus("pending", "approve", author)).toBeNull();
    expect(nextExpenseReportStatus("pending", "approve", reviewer)).toBe("payable");
  });

  it("distinguishes return, rejection and cancellation", () => {
    expect(nextExpenseReportStatus("pending", "return", reviewer)).toBe("returned");
    expect(nextExpenseReportStatus("pending", "reject", reviewer)).toBe("rejected");
    expect(nextExpenseReportStatus("pending", "void", author)).toBe("void");
    expect(nextExpenseReportStatus("rejected", "submit", author)).toBeNull();
    expect(nextExpenseReportStatus("payable", "void", proxy)).toBe("void");
    expect(nextExpenseReportStatus("paid", "void", proxy)).toBeNull();
  });
});
