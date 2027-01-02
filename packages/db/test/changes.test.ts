import { describe, expect, it, vi } from "vitest";
import { appendAuditLog, type AuditEntry, type Db } from "../src/audit";
import { changeOf } from "../src/changes";

const partner = { entity: "partner", entityId: "p", actor: "system" };
const journal = { entity: "journal_entry", entityId: "j", actor: "system" };
const invoice = { entity: "invoice", entityId: "i", actor: "system" };
const posted = { status: "posted", kind: "normal", sourceKind: "manual", reversalOfId: null };
const paid = { id: "payment", cancelledAt: null };
const cases: [AuditEntry, string[]][] = [
  [
    { ...invoice, entity: "payable", action: "payable.register", after: { entryId: "j" } },
    ["payable.registered"],
  ],
  [
    { ...invoice, entity: "payable", action: "payable.pay", after: { entryId: "j" } },
    ["payable.paid"],
  ],
  [
    {
      ...invoice,
      entity: "attendance_closing",
      action: "attendance_closing.close",
      after: { month: "i" },
    },
    ["attendance.closed"],
  ],
  [
    {
      ...invoice,
      entity: "payroll_run",
      action: "payroll_run.confirm",
      after: { payMonth: "2026-12" },
    },
    ["payroll.confirmed"],
  ],
  [
    {
      ...invoice,
      entity: "payroll_bonus_run",
      action: "payroll_bonus_run.confirm",
      after: { payMonth: "2026-12" },
    },
    ["payroll.confirmed"],
  ],
  [{ ...partner, action: "partner.create", after: { id: "p" } }, ["partner.created"]],
  ...["update", "activate", "deactivate", "specified_contractor", "registry_check"].map(
    (verb): [AuditEntry, string[]] => [
      { ...partner, action: "partner." + verb, before: { value: 1 }, after: { value: 2 } },
      ["partner.updated"],
    ],
  ),
  ...["contact_update", "payment_settings_update"].map((verb): [AuditEntry, string[]] => [
    { ...partner, action: "partner." + verb, after: { fields: ["name"] } },
    ["partner.updated"],
  ]),
  [
    { ...partner, action: "partner.payer_name_add", after: { partnerId: "p" } },
    ["partner.updated"],
  ],
  [
    { ...partner, action: "partner.payer_name_remove", before: { partnerId: "p" } },
    ["partner.updated"],
  ],
  [{ ...partner, action: "partner.merge", after: { targetId: "target" } }, ["partner.updated"]],
  [{ ...journal, action: "journal_entry.post", after: posted }, ["entry.posted"]],
  [
    {
      ...journal,
      action: "journal_entry.void",
      before: posted,
      after: { ...posted, status: "voided", reversalEntryId: "r" },
    },
    ["entry.voided"],
  ],
  [
    {
      ...invoice,
      action: "invoice.issue",
      before: { status: "draft" },
      after: { status: "issued" },
    },
    ["invoice.issued"],
  ],
  [
    { ...invoice, action: "invoice.void", before: { status: "sent" }, after: { status: "void" } },
    ["invoice.voided"],
  ],
  [
    {
      ...invoice,
      action: "invoice.pay",
      before: { remaining: 10n },
      after: { ...paid, remaining: 1n },
    },
    ["invoice.payment_recorded"],
  ],
  [
    {
      ...invoice,
      action: "invoice.pay",
      before: { remaining: "10" },
      after: { ...paid, remaining: "0" },
    },
    ["invoice.payment_recorded", "invoice.paid"],
  ],
  [
    {
      ...invoice,
      action: "invoice.cancel_payment",
      before: { payment: paid },
      after: { payment: { ...paid, cancelledAt: "2027-01-01T00:00:00Z" } },
    },
    ["invoice.payment_cancelled"],
  ],
];

describe("監査から変化へ", () => {
  it.each(cases)("$action", (entry, names) => {
    expect(changeOf(entry).map((change) => change.name)).toEqual(names);
    expect(changeOf({ ...entry, entity: "other" })).toEqual([]);
    expect(changeOf({ ...entry, entityId: null })).toEqual([]);
  });
  it("統合先、反対仕訳、給与区分を記録する", () => {
    expect(
      changeOf({ ...partner, action: "partner.merge", after: { targetId: "target" } }),
    ).toMatchObject([{ entityId: "target" }]);
    const payroll = { ...posted, sourceKind: "payroll" };
    expect(changeOf({ ...journal, action: "journal_entry.post", after: payroll })).toMatchObject([
      { restricted: true },
    ]);
    expect(
      changeOf({
        ...journal,
        action: "journal_entry.void",
        before: payroll,
        after: { ...payroll, status: "voided", reversalEntryId: "r" },
      }),
    ).toMatchObject([{ relatedId: "r", restricted: true }]);
  });
  it.each([
    { ...partner, action: "partner.update", before: { name: "同じ" }, after: { name: "同じ" } },
    { ...partner, action: "partner.merge_dismiss", after: { targetId: "target" } },
    { ...partner, action: "partner.csv_import", after: { created: 1 } },
    { ...partner, action: "partner.payer_name_use", after: { partnerId: "p" } },
    { ...journal, action: "journal_entry.post", after: { ...posted, kind: "reversal" } },
    { ...journal, action: "journal_entry.void", before: posted, after: { status: "voided" } },
    { ...journal, action: "journal_entry.correct", after: { replacedById: "r" } },
    {
      ...invoice,
      action: "invoice.discard",
      before: { status: "draft" },
      after: { status: "void" },
    },
    {
      ...invoice,
      action: "invoice.issue",
      before: { status: "issued" },
      after: { status: "issued" },
    },
    { ...invoice, action: "invoice.pay", after: { remaining: 0n } },
    {
      ...invoice,
      action: "invoice.cancel_payment",
      before: { payment: paid },
      after: { payment: paid },
    },
    { ...invoice, entity: "payable", action: "payable.register" },
    { ...invoice, entity: "payable", action: "payable.pay" },
    { ...invoice, entity: "attendance_closing", action: "attendance_closing.close" },
    { ...invoice, entity: "payroll_run", action: "payroll_run.confirm" },
  ])("対象外 $action", (entry) => expect(changeOf(entry)).toEqual([]));
  it("監査のみも変化の候補も往復は一度、変化に金額を渡さない", async () => {
    const create = vi.fn();
    const execute = vi.fn();
    const db = { auditLog: { create }, $executeRaw: execute } as unknown as Db;
    await appendAuditLog(db, { ...invoice, action: "invoice.create" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    await appendAuditLog(db, {
      ...invoice,
      action: "invoice.pay",
      before: { remaining: 100n },
      after: { ...paid, remaining: 0n, amount: 100n },
    });
    expect(execute).toHaveBeenCalledTimes(1);
    const [, at, logs, changes] = execute.mock.calls[0] as [unknown, Date, string, string];
    expect(at).toBeInstanceOf(Date);
    expect(JSON.parse(logs)).toMatchObject([
      { before: { remaining: "100" }, after: { remaining: "0", amount: "100" } },
    ]);
    expect(JSON.parse(changes)).toEqual(
      ["invoice.payment_recorded", "invoice.paid"].map((name) => ({
        id: expect.any(String) as string,
        name,
        entity: "invoice",
        entityId: "i",
        scope: "invoices:read",
        relatedId: null,
        restricted: false,
      })),
    );
  });
});

describe("顧客の変化", () => {
  const events = {
    customer: {
      create: "created",
      update: "updated",
      delete: "deleted",
      restore: "updated",
      erase: "erased",
      "merge.undo": "updated",
    },
    customer_record: { create: "created", update: "updated", delete: "deleted" },
    customer_task: {
      create: "created",
      update: "updated",
      delete: "deleted",
      complete: "completed",
      reopen: "updated",
    },
    deal: {
      create: "created",
      update: "updated",
      delete: "deleted",
      restore: "updated",
      stage: "stage_changed",
    },
  };
  for (const [entity, verbs] of Object.entries(events))
    for (const [verb, suffix] of Object.entries(verbs)) {
      it(entity + "." + verb, () => {
        const row = {
          actor: "system",
          entity,
          entityId: "row",
          action: entity + "." + verb,
          after: { customerId: "customer", name: "架空商店", content: "架空の相談" },
        };
        expect(changeOf(row)).toEqual([
          {
            name: entity + "." + suffix,
            entity,
            entityId: "row",
            relatedId: entity === "customer" ? null : "customer",
            restricted: false,
          },
        ]);
        for (const action of ["own.values", "external_id.set"])
          expect(changeOf({ ...row, action })).toEqual([]);
      });
    }
  it("連絡先と統合は顧客の ID だけを知らせる", () => {
    for (const action of [
      "customer_contact.create",
      "customer_contact.update",
      "customer_contact.delete",
    ]) {
      expect(
        changeOf({
          actor: "system",
          entity: "customer_contact",
          entityId: "contact",
          action,
          after: { customerId: "a" },
        }),
      ).toMatchObject([{ name: "customer.updated", entityId: "a" }]);
    }
    const row = {
      actor: "system",
      entity: "customer",
      action: "customer.merge",
      after: { intoId: "a" },
    };
    expect(changeOf({ ...row, entityId: "b" })).toMatchObject([
      { name: "customer.merged", relatedId: "a" },
    ]);
    expect(changeOf({ ...row, entityId: "a" })).toMatchObject([
      { name: "customer.updated", relatedId: null },
    ]);
  });
});
