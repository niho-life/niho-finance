import { expect, it, vi } from "vitest";
import {
  availableCompanyFeatures,
  booksEnabled,
  featureRecord,
  getCompanyFeatures,
} from "../src/company-features";
import { getSetupProgress } from "../src/setup";
import { loadActionCenter } from "../src/action-center";
import type { Db } from "../src/audit";
import { attendance as dbAttendance } from "../src/features/attendance";
vi.mock("../src/features", () => ({
  get features() {
    return [dbAttendance];
  },
}));
const company = { ...featureRecord("column", () => true), laborInsuranceNumber: null };
const db = {
  company: { findFirst: () => company },
  segment: { findMany: () => [] },
  employee: { findFirst: () => null },
  user: { findFirst: () => null },
} as unknown as Db;
it("列が入でも、選んだ機能と土台のキーだけを使う", async () => {
  const keys = availableCompanyFeatures().map((feature) => feature.key);
  expect(keys).toEqual(["paidLeave", "attendance", "chatNotifications", "externalApi"]);
  const effective = await getCompanyFeatures(db);
  expect(featureRecord("key", (feature) => effective[feature.key])).toEqual(
    featureRecord("key", (feature) => keys.some((key) => key === feature.key)),
  );
  expect(await booksEnabled(db)).toBe(false);
  expect(await getSetupProgress(db)).toMatchObject({ ready: true, current: "complete" });
});
it("要対応に勤怠の承認だけを出す", async () => {
  const prisma = {
    ...db,
    company: { findFirst: () => ({ ...company, paidLeaveEnabled: false }) },
    attendanceCorrection: {
      findMany: () => [
        { id: "example", workDate: new Date("2026-01-01"), employee: { name: "例" } },
      ],
    },
    comment: { findMany: () => [] },
  } as unknown as Db;
  const result = await loadActionCenter(prisma, "2026-01-02", {
    commentRole: "employee",
    expenseApprovalActorId: "example",
  });
  expect(result.items.map((item) => item.title)).toEqual(["勤怠修正"]);
});
