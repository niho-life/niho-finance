import type * as Db from "@niho-finance/db";
import { vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), audit: vi.fn(), worked: false }));
vi.mock("@/lib/authz", () => ({
  authorizeRoute: mocks.auth,
  selfServiceIdentity: () => ({ email: "owner@example.com" }),
}));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getPrismaClient: () => ({}),
  todayInJapan: () => "2026-12-01",
  getCompanyFeatures: () => ({ attendance: true }),
  getWorkSettings: () => ({ wageClosingDay: 31 }),
  recordExport: mocks.audit,
  previewAttendanceClosing: () => ({
    employees: [
      {
        name: mocks.worked ? "架空 花子" : "  =1+1",
        period: { start: "2026-11-01", end: "2026-11-30" },
        records: [],
        days: [
          {
            date: "2026-11-02",
            type: "workday",
            leave: "absence",
            workedMinutes: mocks.worked ? 540 : 0,
            withinMinutes: 0,
            overtimeMinutes: mocks.worked ? 60 : 0,
            holidayMinutes: 0,
            nightMinutes: 0,
            latenessMinutes: 0,
          },
        ],
        summary: {
          attendedDays: mocks.worked ? 1 : 0,
          absentDays: mocks.worked ? 0 : 1,
          paidLeaveDays: 0,
          paidLeaveMinutes: 0,
        },
      },
    ],
  }),
}));
export { mocks };
