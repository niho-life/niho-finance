import { expect, it } from "vitest";
import { auditLogCsv } from "../app/(app)/settings/audit-log/_csv";

it("writes an Excel-readable audit CSV without raw actions or spreadsheet formulas", () => {
  const bytes = auditLogCsv([
    {
      id: "example",
      at: new Date("2031-01-01T00:00:00Z"),
      actor: "accountant@example.com",
      action: "unlabelled.custom_operation",
      entity: "unknown",
      entityId: null,
      target: null,
      journalEntryId: null,
      before: null,
      after: null,
      reason: "=架空の数式",
    },
  ]);
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const csv = new TextDecoder().decode(bytes);
  expect(csv.split("\r\n")[0]).toBe("日時,実行者,操作,対象,内容");
  expect(csv).toContain(",登録,その他,'=架空の数式");
  expect(csv).not.toContain("unlabelled.custom_operation");
});

it("redacts salary and personal change values in the default CSV", () => {
  const row = {
    id: "example",
    at: new Date("2031-01-01T00:00:00Z"),
    actor: "system",
    action: "employee.update",
    entity: "employee",
    entityId: "employee-internal-id",
    target: null,
    journalEntryId: null,
    reason: null,
    before: {
      id: "employee-internal-id",
      basePay: "500000",
      name: "架空の旧氏名",
      kind: "employee",
    },
    after: { id: "employee-internal-id", basePay: "600000", name: "架空の新氏名", kind: "officer" },
  };
  const csv = new TextDecoder().decode(auditLogCsv([row]));
  expect(csv).toContain("基本給");
  expect(csv).toContain("氏名・名称");
  expect(csv).not.toMatch(/employee-internal-id|600000|架空の新氏名|officer/);
  const detailed = new TextDecoder().decode(auditLogCsv([row], {}, true));
  expect(detailed).toContain("500000 → 600000");
  expect(detailed).toContain("従業員 → 役員");
  expect(detailed).not.toContain("employee-internal-id");
});
