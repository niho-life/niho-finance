import { describe, expect, it } from "vitest";
import { hireFilingSlots } from "../src";

describe("入社時の届出期限", () => {
  it("資格取得届は資格取得日を使い、未登録の場合は入社日を使う", () => {
    const base = {
      employeeId: "employee-test",
      name: "架空 従業員",
      hiredOn: "2026-11-15" as const,
      socialInsured: true,
      employmentInsured: false,
    };
    expect(hireFilingSlots({ ...base, insuredFrom: "2026-12-01" })).toEqual([
      {
        ruleKey: "payroll.hire.employee-test.social_insurance",
        dueDate: "2026-12-06",
        title: "架空 従業員 健康保険・厚生年金の資格取得届",
      },
    ]);
    expect(hireFilingSlots({ ...base, insuredFrom: null })[0]?.dueDate).toBe("2026-11-20");
  });
});
