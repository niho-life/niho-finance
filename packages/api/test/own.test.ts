import type * as Database from "@niho-finance/db";
import { getCompanyFeatures, type Db } from "@niho-finance/db";
import { expect, it, vi } from "vitest";
import { runUserOperation } from "../src/run";
import { entryOperations } from "../src/operations/entries";
import { payrollOperations } from "../src/operations/payroll";
import { partnerOperations } from "../src/operations/partners";

vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Database>()),
  getCompanyFeatures: vi.fn(),
}));

it("機能、利用者の役割、給与の権限、キー、入力の順に確かめる", async () => {
  const operations = [
    ...entryOperations.operations,
    ...payrollOperations.operations,
    ...partnerOperations.operations,
  ];
  const name = (key: string) => operations.find((operation) => operation.name === key)!.name;
  const db = {} as Db;
  const user = { role: "accountant", email: "user@example.test" } as const;
  const features = vi.mocked(getCompanyFeatures);
  features.mockResolvedValue({ externalApi: false, books: false, payroll: true } as Awaited<
    ReturnType<typeof getCompanyFeatures>
  >);
  await expect(runUserOperation(db, user, name("entries.void"), {}, null)).rejects.toMatchObject({
    code: "feature_disabled",
  });
  await expect(
    runUserOperation(db, { ...user, role: "viewer" }, name("partners.create"), {}, null),
  ).rejects.toMatchObject({ code: "insufficient_scope" });
  await expect(runUserOperation(db, user, name("payroll.get"), {}, null)).rejects.toMatchObject({
    code: "insufficient_scope",
  });
  await expect(
    runUserOperation(db, { ...user, payrollAccess: true }, name("payroll.get"), {}, null),
  ).rejects.toMatchObject({ name: "ZodError" });
  await expect(runUserOperation(db, user, name("partners.create"), {}, null)).rejects.toMatchObject(
    {
      code: "invalid_request",
    },
  );
  await expect(runUserOperation(db, user, name("partners.get"), {}, null)).rejects.toMatchObject({
    name: "ZodError",
  });
});
