// Requires features: attendance payroll
import { mocks } from "./support/attendance-export-mocks";
import { expect, it } from "vitest";
import { GET } from "@/app/(app)/attendance/export/route";
import type * as Db from "@niho-finance/db";
import { previewAttendance } from "@niho-finance/db";
it("月の集計を給与に渡すと分単位の時間をそのまま読む", async () => {
  mocks.worked = true;
  const response = await GET(
    new Request("https://example.com/attendance/export?month=2026-11&kind=summary"),
  );
  const db = {
    employee: {
      findMany: () => [
        { id: "worker", name: "架空 花子", payType: "monthly", hiredOn: null, leftOn: null },
      ],
    },
    attendanceAlias: { findMany: () => [] },
    payrollSettings: {
      findUnique: () => ({ weekdays: [1, 2, 3, 4, 5], averageWorkMinutes: 9600 }),
    },
  } as unknown as Db.Db;
  const preview = await previewAttendance(
    db,
    "2026-11",
    new Uint8Array(await response.arrayBuffer()),
    {
      choices: {},
      scheduledDays: 1,
    },
  );
  expect(preview.step).toBe("review");
  expect(preview.mapping.timeFormat).toBe("minutes");
  expect(preview.rows).toMatchObject([
    {
      employeeId: "worker",
      attendance: { attendedDays: 1, workedMinutes: 540, overtimeMinutes: 60 },
    },
  ]);
});
