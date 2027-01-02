// Requires features: customers
import { describe, expect, it } from "vitest";
import { taskGroup } from "../src/customer-records";
import { customerAuditFields, customerSearchText } from "../src/customers";
import {
  customerContactSchema,
  customerRecordSchema,
  customerSchema,
  customerTaskSchema,
  dealSchema,
  dealStageChangeSchema,
  dealStageName,
  normalizeCustomerText,
} from "../src/customer-schemas";

it("予定は今日を含めず翌日から7日後までを同じ区切りにする", () => {
  const today = "2027-01-02";
  expect(taskGroup("2027-01-01", today)).toBe("overdue");
  expect(taskGroup(today, today)).toBe("today");
  expect(taskGroup("2027-01-03", today)).toBe("withinWeek");
  expect(taskGroup("2027-01-09", today)).toBe("withinWeek");
  expect(taskGroup("2027-01-10", today)).toBe("later");
});

describe("顧客・案件", () => {
  it("表記の違いを吸収し、検索記号を文字として残す", () => {
    expect(normalizeCustomerText(" Ａb　ひらがな ｶﾞ %_ ")).toBe("abヒラガナガ%_");
    expect(normalizeCustomerText("（０３）１２−３４", true)).toBe("031234");
    const customer = customerSchema.parse({
      kind: "company",
      name: "架空",
      phone: "０３-１２３４",
    });
    const contact = customerContactSchema.parse({
      name: "担当者",
      nameKana: "やまだ",
      email: "A@example.com",
    });
    expect(customerSearchText(customer, [contact])).toContain("ヤマダ");
    expect(customerSearchText(customer, [contact])).toContain("031234");
    expect(customerSearchText(customer, [contact])).toContain("a@example.com");
  });

  it("入力の上限と必須項目を検査する", () => {
    const customer = { kind: "person", name: "架空" };
    for (const [key, max] of Object.entries({
      name: 100,
      nameKana: 100,
      source: 50,
      address: 300,
      memo: 2000,
      phone: 30,
      mobile: 30,
    })) {
      expect(customerSchema.safeParse({ ...customer, [key]: "1".repeat(max) }).success).toBe(true);
      expect(customerSchema.safeParse({ ...customer, [key]: "1".repeat(max + 1) }).success).toBe(
        false,
      );
    }
    for (const invalid of [{ name: "　 " }, { email: "a@" }, { phone: "12a" }, { mobile: "()" }])
      expect(customerSchema.safeParse({ ...customer, ...invalid }).success).toBe(false);
    expect(customerContactSchema.safeParse({ name: "架空", role: "a".repeat(101) }).success).toBe(
      false,
    );
    expect(
      customerTaskSchema.safeParse({
        content: "a".repeat(101),
        dueOn: "2027-01-01",
        assigneeId: "u",
      }).success,
    ).toBe(false);
    expect(customerTaskSchema.parse({ dueOn: "2027-01-01", assigneeId: "a" }).content).toBe("連絡");
    expect(customerTaskSchema.safeParse({ content: "予定", dueOn: "2027-01-01" }).success).toBe(
      false,
    );
    expect(customerRecordSchema.parse({ content: "記録" }).kind).toBe("phone");
    expect(customerRecordSchema.safeParse({ content: "a".repeat(5001) }).success).toBe(false);
    expect(
      customerRecordSchema.safeParse({ content: "記録", occurredAt: new Date(Date.now() + 61000) })
        .success,
    ).toBe(false);
    expect(dealStageName.safeParse("a".repeat(21)).success).toBe(false);
    expect(
      dealStageChangeSchema.safeParse({ stageId: "s", lossNote: "a".repeat(501) }).success,
    ).toBe(false);
    expect(dealSchema.safeParse({ title: "a".repeat(101) }).success).toBe(false);
    for (const amount of ["-1", "1.5", "1" + "0".repeat(12)])
      expect(dealSchema.safeParse({ title: "案件", amount }).success).toBe(false);
    expect(dealSchema.parse({ title: "案件", amount: "999999999999" }).amount).toBe(999999999999n);
    expect(dealSchema.parse({ title: "案件", amount: "0" }).amount).toBe(0n);
  });

  it("監査に残す値を限定し、変更した項目の名前を残す", () => {
    const before = {
      name: "架空",
      phone: "012",
      content: "内容",
      memo: "文",
      stageId: "a",
      amount: 0n,
    };
    const after = {
      ...before,
      name: "変更",
      phone: "345",
      content: "記録",
      stageId: "b",
      amount: 123n,
      lossNote: "補足",
      searchText: "秘密",
    };
    expect(customerAuditFields(before, after)).toEqual({
      before: { stageId: "a", amount: 0n },
      after: {
        stageId: "b",
        amount: 123n,
        changedFields: ["name", "phone", "content", "stageId", "amount", "lossNote"],
      },
    });
  });
});
