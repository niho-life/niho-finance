import { describe, expect, it } from "vitest";
import { accountGuidanceNote } from "../app/(app)/entries/_components/form-kit";

describe("account guidance on normal screens", () => {
  it("hides custom notes containing internal account or tax codes", () => {
    const accountCodes = new Set(["5100", "5110", "5325"]);
    expect(accountGuidanceNote("個人への委託は 5110", accountCodes)).toBeNull();
    expect(accountGuidanceNote("税区分は purchase_10_ni", accountCodes)).toBeNull();
    expect(accountGuidanceNote("税区分は ＰＵＲＣＨＡＳＥ＿１０＿ＮＩ", accountCodes)).toBeNull();
  });

  it("keeps user-facing notes and numbers that are not account codes", () => {
    const accountCodes = new Set(["5100", "5110", "5325"]);
    expect(accountGuidanceNote("2026 年に更新", accountCodes)).toBe("2026 年に更新");
    expect(accountGuidanceNote("個人への委託は業務委託費", accountCodes)).toBe(
      "個人への委託は業務委託費",
    );
  });
});
