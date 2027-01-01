// Requires features: books payroll
import type * as Database from "@niho-finance/db";
import { getCompanyFeatures, type Db } from "@niho-finance/db";
import { expect, it, vi } from "vitest";
import { runUserOperation } from "../src/run";

vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Database>()),
  getCompanyFeatures: vi.fn(),
}));

it("機能、利用者の役割、給与の権限、キー、入力の順に確かめる", async () => {
  const db = {} as Db;
  const user = { role: "accountant", email: "user@example.test" } as const;
  const features = vi.mocked(getCompanyFeatures);
  features.mockResolvedValue({ externalApi: false, books: false, payroll: true } as Awaited<
    ReturnType<typeof getCompanyFeatures>
  >);
  await expect(runUserOperation(db, user, "entries.void", {}, null)).rejects.toMatchObject({
    code: "feature_disabled",
  });
  await expect(
    runUserOperation(db, { ...user, role: "viewer" }, "partners.create", {}, null),
  ).rejects.toMatchObject({ code: "insufficient_scope" });
  await expect(runUserOperation(db, user, "payroll.get", {}, null)).rejects.toMatchObject({
    code: "insufficient_scope",
  });
  await expect(
    runUserOperation(db, { ...user, payrollAccess: true }, "payroll.get", {}, null),
  ).rejects.toMatchObject({ name: "ZodError" });
  await expect(runUserOperation(db, user, "partners.create", {}, null)).rejects.toMatchObject({
    code: "invalid_request",
  });
  await expect(runUserOperation(db, user, "partners.get", {}, null)).rejects.toMatchObject({
    name: "ZodError",
  });
});
