import { describe, expect, it } from "vitest";
import { readRecipientSnapshot } from "../src/invoices";
import { receiptIssueSchema } from "../src/schemas";

describe("recipient contact names", () => {
  const receiptInput = { issueDate: "2026-12-14" };

  it("distinguishes an omitted name from a blank name and trims the input", () => {
    expect(receiptIssueSchema.parse(receiptInput).recipientContactName).toBeUndefined();
    expect(
      receiptIssueSchema.parse({ ...receiptInput, recipientContactName: "　 " })
        .recipientContactName,
    ).toBeNull();
    expect(
      receiptIssueSchema.parse({ ...receiptInput, recipientContactName: "　架空担当 " })
        .recipientContactName,
    ).toBe("架空担当");
  });

  it.each(["架空担当\n", "架空担当\n架空担当", "名".repeat(101)])(
    "reports invalid input on the contact field",
    (recipientContactName) => {
      const parsed = receiptIssueSchema.safeParse({ ...receiptInput, recipientContactName });
      expect(parsed.error?.issues[0]?.path).toEqual(["recipientContactName"]);
    },
  );

  it("reads an issued document from before the contact field was added", () => {
    expect(readRecipientSnapshot({ name: "架空商会", address: null })).toEqual({
      name: "架空商会",
      address: null,
      contactName: null,
      honorific: "company",
    });
  });
});
