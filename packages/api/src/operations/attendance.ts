import { attendanceResource } from "../resources";
import {
  attendanceClosingRows,
  devicePunch,
  employeeSelect,
  fromDbDateOrNull,
  monthSummary,
  recordsAttendance,
  todayInJapan,
  toDbDate,
  totals,
} from "@niho-finance/db";
import { z } from "zod";
import { externalIdField, pageInput, pageOf, pageOutput } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { createNumbered, missing } from "./books";

const read = {
  method: "GET",
  scope: "attendance:read",
  access: "accountant",
  feature: "attendance",
} as const;
const id = z.string();
const employees = defineOperation({
  ...read,
  name: "attendance.employees",
  summary: "従業員の一覧",
  path: "/employees",
  input: z.strictObject({ ...pageInput, status: z.enum(["active", "inactive"]).optional() }),
  output: pageOutput(
    z.object({
      id,
      name: z.string(),
      status: z.enum(["active", "inactive"]),
      hiredOn: z.iso.date().nullable(),
      leftOn: z.iso.date().nullable(),
      recordsAttendance: z.boolean(),
    }),
  ),
  async run(db, input, context) {
    const today = toDbDate(todayInJapan(context.now));
    const active = { isActive: true, OR: [{ leftOn: null }, { leftOn: { gte: today } }] };
    const rows = await db.employee.findMany({
      select: employeeSelect,
      where: input.status === undefined ? {} : input.status === "active" ? active : { NOT: active },
      orderBy: { id: "asc" },
    });
    const page = pageOf(rows, input, (row) => row.id);
    return {
      ...page,
      items: page.items.map((row) => ({
        id: row.id,
        name: row.name,
        status:
          row.isActive && (!row.leftOn || row.leftOn >= today)
            ? ("active" as const)
            : ("inactive" as const),
        hiredOn: fromDbDateOrNull(row.hiredOn),
        leftOn: fromDbDateOrNull(row.leftOn),
        recordsAttendance: recordsAttendance(row),
      })),
    };
  },
});

const punch = defineOperation({
  ...read,
  method: "POST",
  scope: "attendance:write",
  name: "attendance.punch",
  summary: "機器からの打刻",
  path: "/attendance/punches",
  entity: "attendance_punch",
  status: 201,
  input: z.strictObject({
    employeeId: id,
    kind: z.enum(["clock_in", "break_start", "break_end", "clock_out"]),
    punchedAt: z.iso.datetime().describe("UTC の打刻時刻"),
    externalId: externalIdField,
  }),
  output: z.object({ id, workDate: z.iso.date() }),
  run(tx, input, context) {
    return createNumbered(tx, context, "attendance_punch", input.externalId, async () => {
      if (
        !(await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } }))
      )
        return missing();
      return devicePunch(tx, {
        employeeId: input.employeeId,
        kind: input.kind,
        now: new Date(input.punchedAt),
        actor: { ...context, receivedAt: context.now },
      });
    });
  },
});

const monthly = defineOperation({
  ...read,
  name: "attendance.monthly",
  summary: "締め月の勤怠",
  path: "/attendance/monthly",
  input: z.strictObject({
    ...pageInput,
    month: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/)
      .refine((m) => m >= "0002-01"),
  }),
  output: pageOutput(
    z.object({
      employeeId: id,
      name: z.string(),
      period: z.object({ start: z.iso.date(), end: z.iso.date() }),
      closed: z.boolean(),
      attendedDays: z.int(),
      scheduledDays: z.int(),
      workedMinutes: z.int(),
      overtimeMinutes: z.int(),
      holidayMinutes: z.int(),
      nightMinutes: z.int(),
      paidLeaveDays: z.number(),
      checkDays: z.int(),
    }),
  ),
  async run(db, input, context) {
    const { employees } = await attendanceClosingRows(db, input.month as `${number}-${number}`);
    const page = pageOf(employees, input, (row) => row.id);
    return {
      ...page,
      items: page.items.map((row) => {
        const { attendance, check } = monthSummary(
          { days: row.records, details: row.days },
          todayInJapan(context.now),
        );
        return {
          employeeId: row.id,
          name: row.name,
          period: row.period,
          closed: row.closed,
          attendedDays: attendance,
          scheduledDays: row.summary.scheduledDays,
          paidLeaveDays: row.summary.paidLeaveDays,
          checkDays: check,
          ...totals(row.days),
        };
      }),
    };
  },
});
export const attendanceOperations = {
  resource: attendanceResource.resource,
  label: attendanceResource.label,
  operations: [employees, punch, monthly],
} as const satisfies OperationGroup;
