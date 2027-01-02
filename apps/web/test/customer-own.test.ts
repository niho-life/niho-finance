// Requires features: customers
import { expect, it, vi } from "vitest";
import * as Database from "@niho-finance/db";
import type { Db } from "@niho-finance/db";
import { ownValues } from "../lib/own/values";
import { display } from "../lib/own/items";
import { readFileSync } from "node:fs";

vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  getCompanyFeatures: vi.fn(() => ({ customers: true })),
  ownTarget: vi.fn(() => true),
  appendAuditLog: vi.fn(),
}));
const { customerExport, appendAuditLog, getCompanyFeatures } = Database;
const field = { key: "area", label: "地域", type: "text" } as const;
const user = { email: "staff@example.com", role: "employee" as const, customerAccess: true };
const items = { customer: [field], deal: [field] };
it.each(["customer", "deal"] as const)("権限と値を含めない監査 %s", async (on) => {
  const db = {
    ownValue: { findUnique: vi.fn(), upsert: vi.fn() },
  } as unknown as Db;
  const signal = new AbortController().signal;
  for (const role of ["viewer", "accountant", "employee"] as const) {
    await expect(
      ownValues(db, items, { ...user, role, customerAccess: false }, signal, on, "a"),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  }
  await expect(
    ownValues(db, items, user, signal, on, "a", { area: "架空の地域" }),
  ).resolves.toMatchObject({ editable: true });
  const audit = vi.mocked(appendAuditLog).mock.lastCall?.[1];
  expect(audit?.after).toEqual({ changedFields: ["area"] });
  expect(audit?.before).toBeUndefined();
  vi.mocked(getCompanyFeatures).mockResolvedValueOnce({ customers: false } as Awaited<
    ReturnType<typeof getCompanyFeatures>
  >);
  await expect(ownValues(db, items, user, signal, on, "a")).rejects.toMatchObject({
    code: "insufficient_scope",
  });
});
it("顧客と案件の CSV の最後に表示値を安全に足す", async () => {
  const common = { id: "a", createdAt: new Date(), assignee: null };
  const db = {
    customer: {
      findMany: () =>
        Promise.resolve([{ ...common, name: "架空商店", kind: "company", contacts: [] }]),
    },
    customerRecord: { groupBy: () => Promise.resolve([]) },
    customerTask: { groupBy: () => Promise.resolve([]) },
    deal: {
      groupBy: () => Promise.resolve([]),
      findMany: () =>
        Promise.resolve([
          {
            ...common,
            title: "架空案件",
            customer: { name: "架空商店" },
            stage: { kind: "open", name: "相談" },
            expectedOn: null,
            closedOn: null,
          },
        ]),
    },
    ownValue: { findMany: () => Promise.resolve([{ targetId: "a", values: { area: "=架空" } }]) },
  } as unknown as Db;
  for (const kind of ["customers", "deals"] as const) {
    const { csv } = await customerExport(db, kind, [
      { ...field, display: (value) => display(field, value) },
    ]);
    expect(csv).toContain(",地域");
    expect(csv).toContain(",'=架空");
  }
});
it("顧客の右列と収支を使えない場合の案件欄に配置する", () => {
  const read = (path: string) =>
    readFileSync(new URL("../app/customers/" + path, import.meta.url), "utf8");
  const page = read("[id]/page.tsx");
  const detail = read("[id]/detail.tsx");
  expect(page).toContain('ownCustomer={<OwnDetail on="customer"');
  expect(page).toContain('only && !context.profit ? <OwnDetail on="deal"');
  expect(detail).toContain("{only?.id === d.id && ownDeal}");
  expect(detail.indexOf("{ownCustomer}")).toBeGreaterThan(detail.indexOf("</dl>"));
});
