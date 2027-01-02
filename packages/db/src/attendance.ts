import { createHash } from "node:crypto";
import { decodeCsvBytes, parseCsvTable } from "@niho-finance/ledger";
import {
  paidDays,
  workPeriod,
  ATTENDANCE_COLUMNS,
  attendanceDays,
  wageTarget,
  type WageTerms,
  type calculateWage,
  attendanceNotices,
  attendanceFields,
  attendanceHeaders,
  decisionHeaders,
  doubleCountWarnings,
  fields,
  headerRow,
  needsTimeFormat,
  openItems,
  requiredFields,
  sameMapping,
  suggestMapping,
  templateMapping,
  timeFields,
  MINUTES_PER_MONTH,
  prorationFor,
  shiftYearMonth,
  type Field,
  type AttendanceMapping,
  attendanceMinutes,
  attendanceProblems,
  calculateAttendance,
  monthlyPayStatus,
  isYearMonth,
  prorate,
  type AllowanceAmount,
  type AttendanceInput,
  type Proration,
  type YearMonth,
} from "@niho-finance/payroll";
import { formatYen, type Money } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { toDbDate, fromDbDateOrNull, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./actor-types";
import { lockSettings, runInTransaction } from "./transaction";

import type { AttendanceSummary } from "./generated/prisma/client";
import { payMonthFor } from "./attendance-closing";
import { effectiveTerms, settingsOf } from "./workdays";
import { getPayrollSettings } from "./payroll-settings-read";
import { toEmployeeRecord, calculatedAmounts } from "./payroll-employee";

const monthField = z.custom<YearMonth>(isYearMonth, "支給月を確認してください");

export function attendanceInput(row: AttendanceSummary): AttendanceInput {
  const {
    scheduledDays,
    attendedDays,
    absentDays,
    paidLeaveDays,
    workedMinutes,
    paidLeaveMinutes,
    withinMinutes,
    latenessMinutes,
    overtimeMinutes,
    holidayMinutes,
    nightMinutes,
    over60Minutes,
    averageWorkMinutes,
  } = row;
  return {
    workedDays: row.workedDays,
    ...(row.workedLeaveMinutes ? { workedLeaveMinutes: row.workedLeaveMinutes } : {}),
    scheduledOvertimeMinutes: row.scheduledOvertimeMinutes ?? 0,
    scheduledDays: Number(scheduledDays),
    attendedDays: Number(attendedDays),
    absentDays: Number(absentDays),
    paidLeaveDays: Number(paidLeaveDays),
    workedMinutes,
    paidLeaveMinutes,
    withinMinutes,
    latenessMinutes,
    overtimeMinutes,
    holidayMinutes,
    nightMinutes,
    over60Minutes,
    averageWorkMinutes,
  };
}

const labels = z
  .array(z.string().min(1).max(200))
  .max(200)
  .refine((list) => new Set(list).size === list.length);
const mappingSchema = z.strictObject({
  fields: z.record(z.enum(fields), labels),
  ignored: labels,
  timeFormat: z.enum(["decimal", "clock", "minutes"]).nullable(),
});
const inputSchema = z.strictObject({
  usePaidLeave: z.boolean().optional(),
  choices: z.record(z.string().regex(/^\d{1,2}$/), z.string().max(64)),
  mapping: mappingSchema.optional(),
  scheduledDays: z.number().min(0).max(31).multipleOf(0.5).optional(),
  averageWorkMinutes: z.number().int().min(1).max(MINUTES_PER_MONTH).optional(),
  /** `version` of the preview the user confirmed. */
  confirmed: z.string().max(64).optional(),
});

async function employeesOf(db: Db, month: YearMonth) {
  return (
    await db.employee.findMany({
      where: {
        payrollReady: true,
        kind: "employee",
        OR: [{ isActive: true }, { leftOn: { not: null } }],
      },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        hiredOn: true,
        leftOn: true,
        payType: true,
        unitPay: true,
        dailyWorkMinutes: true,
        commuteDaily: true,
        commuteAllowance: true,
      },
    })
  ).filter(({ hiredOn, leftOn }) =>
    monthlyPayStatus(fromDbDateOrNull(leftOn), month, fromDbDateOrNull(hiredOn), "csv"),
  );
}

/** What a person's hours are multiplied by; monthly pay does not depend on the import. */
const wageKey = (row: Awaited<ReturnType<typeof employeesOf>>[number] | undefined) =>
  row && row.payType !== "monthly"
    ? [row.payType, row.unitPay, row.dailyWorkMinutes, row.commuteDaily, row.commuteAllowance].map(
        String,
      )
    : null;

const nameKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ");
const TOTAL_ROW = /^(?:総?合計|総計|小計|平均|計$)/;
/** A row without a name is a gap only when it has no data, or is labelled as a total. */
const isGap = (row: string[]) =>
  row.some((value) => TOTAL_ROW.test(nameKey(value))) ||
  row.every((value) => /^[\s0:.,\-ー—日時間分h]*$/i.test(value.normalize("NFKC")));

function mappingFor(
  headers: string[],
  decisions: string[],
  explicit: AttendanceMapping | undefined,
  stored: unknown,
) {
  const inFile = (name: string) => headers.includes(name);
  const usedOf = (mapping: AttendanceMapping) => Object.values(mapping.fields).flat();
  if (explicit && ![...usedOf(explicit), ...explicit.ignored].every(inFile))
    throw new SettingsError("CSV にある列を選んでください");
  const standard = templateMapping(headers);
  // A template with columns added is mapped like any other file, so the added ones are asked for.
  const template = !!standard && decisions.every((name) => usedOf(standard).includes(name));
  const exportedSummary = ["開始日", "終了日", "状態", "労働(分)", "時間外(分)"].every((name) =>
    headers.includes(name),
  );
  const previous = mappingSchema.safeParse(stored).data;
  if (previous) previous.ignored = previous.ignored.filter(inFile);
  // A stored column that is gone stays in the mapping until the user replaces or removes it.
  const mapping =
    explicit ??
    (template ? standard : null) ??
    (exportedSummary ? { ...suggestMapping(headers), timeFormat: "minutes" as const } : null) ??
    (previous && (!standard || usedOf(previous).every(inFile)) ? previous : null) ??
    standard ??
    suggestMapping(headers);
  const used = usedOf(mapping);
  if (mapping.ignored.some((name) => used.includes(name)))
    throw new SettingsError("使う列と使わない列を確かめてください");
  return { mapping, template };
}

/**
 * 有休 and 法定休日 are paid apart from 日給: a day also counted in 出勤日数 is paid twice. The day of an
 * hourly 有休 does count, so its hours must come off once: as 遅刻早退 in the file, or here when they
 * come from the leave records.
 */
function dailyNotices(payType: string, attendance: AttendanceInput, scheduled: boolean) {
  if (payType !== "daily") return [];
  const { attendedDays, absentDays, paidLeaveDays, scheduledDays, holidayMinutes } = attendance;
  const extra = attendedDays + absentDays + paidLeaveDays - scheduledDays;
  const apart = [paidLeaveDays > 0 ? "有休" : "", holidayMinutes > 0 ? "法定休日" : ""]
    .filter(Boolean)
    .join("・");
  return [
    ...(scheduled && extra > 0
      ? [`出勤・欠勤・有休の合計が、所定労働日数より ${extra} 日多くなっています`]
      : []),
    ...(apart
      ? [`${apart}の分は日給と別に払います。出勤日数に${apart}の日が入っていないか確かめてください`]
      : []),
    ...(attendance.paidLeaveMinutes > 0
      ? [
          attendance.workedLeaveMinutes
            ? "時間単位の有休は日給の基本給から引いて払います。休んだ時間が遅刻早退に入っていると二重に引くので、確かめてください"
            : "時間単位の有休は日給と別に払います。休んだ時間が遅刻早退に入っていないと二重に払うので、確かめてください",
        ]
      : []),
  ];
}

type ImportInput = z.infer<typeof inputSchema>;
function readRow(
  cells: (key: Field) => string[],
  format: AttendanceMapping["timeFormat"],
  input: ImportInput,
  needs: Set<Field>,
  payType: "monthly" | "hourly" | "daily" = "monthly",
  registered = 0,
  registeredMinutes = { paid: 0, worked: 0 },
) {
  const errors: string[] = [];
  const empty = (key: Field) => cells(key).every((value) => !value.trim());
  const sum = (key: Field) => {
    const values = cells(key).map((value) =>
      timeFields.includes(key)
        ? attendanceMinutes(value, format ?? "decimal")
        : attendanceDays(value),
    );
    if (values.some((value) => value === null)) {
      errors.push(`${attendanceFields[key]}の形式を確認してください`);
      return -1;
    }
    return values.reduce<number>((total, value) => total + (value ?? 0), 0);
  };
  const defaulted = (key: "scheduledDays" | "averageWorkMinutes") => {
    if (!empty(key)) return sum(key);
    needs.add(key);
    return input[key] ?? 0;
  };
  if (empty("attendedDays")) errors.push("出勤日数が空です");
  const overtimeMinutes = sum("overtimeMinutes");
  const attendance: AttendanceInput = {
    attendedDays: sum("attendedDays"),
    absentDays: sum("absentDays"),
    paidLeaveDays: input.usePaidLeave && registered ? registered : sum("paidLeaveDays"),
    scheduledDays: 0,
    averageWorkMinutes: defaulted("averageWorkMinutes"),
    paidLeaveMinutes:
      input.usePaidLeave && registeredMinutes.paid
        ? registeredMinutes.paid
        : sum("paidLeaveMinutes"),
    latenessMinutes: sum("latenessMinutes"),
    workedMinutes: empty("workedMinutes") ? null : sum("workedMinutes"),
    withinMinutes: sum("withinMinutes"),
    scheduledOvertimeMinutes: 0,
    workedLeaveMinutes: input.usePaidLeave && payType === "daily" ? registeredMinutes.worked : 0,
    overtimeMinutes,
    over60Minutes: cells("over60Minutes").length
      ? sum("over60Minutes")
      : Math.max(overtimeMinutes - 3600, 0),
    holidayMinutes: sum("holidayMinutes"),
    nightMinutes: sum("nightMinutes"),
  };
  const variable = payType !== "monthly";
  attendance.scheduledDays =
    variable && empty("scheduledDays")
      ? attendance.attendedDays + attendance.absentDays + attendance.paidLeaveDays
      : defaulted("scheduledDays");
  if (payType === "hourly" && attendance.workedMinutes === null)
    errors.push("時給の計算に、総労働時間の列が要ります");
  if (!errors.length) {
    // Validate independent fields even while the shared values are missing.
    const pendingDays = !variable && empty("scheduledDays") && input.scheduledDays === undefined;
    const pendingAverage = empty("averageWorkMinutes") && input.averageWorkMinutes === undefined;
    errors.push(
      ...attendanceProblems({
        ...attendance,
        scheduledDays: pendingDays ? 31 : attendance.scheduledDays,
        averageWorkMinutes: pendingAverage ? 1 : attendance.averageWorkMinutes,
      }),
    );
  }
  const target = payType === "monthly" ? null : wageTarget(payType, attendance);
  const notices = variable
    ? dailyNotices(payType, attendance, !empty("scheduledDays"))
    : attendanceNotices(attendance);
  return { attendance, target, errors, notices: errors.length ? [] : notices };
}

function workdays(month: YearMonth, weekdays: number[]) {
  return prorationFor(month, null, null, "workdays", weekdays).total;
}

export async function previewAttendance(
  db: Db,
  monthInput: unknown,
  bytes: Uint8Array,
  input: unknown,
) {
  const month = monthField.parse(monthInput);
  const options = inputSchema.parse(input);
  let table: string[][];
  try {
    table = parseCsvTable(decodeCsvBytes(bytes).text, ",", { rejectUnclosedQuote: true });
  } catch {
    throw new SettingsError("勤怠 CSV の引用符と文字コードを確かめてください");
  }
  if (table.some((row) => row.length > 200))
    throw new SettingsError("一度に取り込めるのは 200 列までです");
  const index = headerRow(table);
  const headers = attendanceHeaders(table[index] ?? []);
  const data = table.slice(index + 1);
  if (data.length > 100) throw new SettingsError("一度に取り込めるのは 100 行までです");
  if (!headers.length || !data.length) throw new SettingsError("勤怠を 1 行以上入力してください");
  if (
    headers.some((name) => name.length > 200) ||
    data.some((row) => row.slice(headers.length).some((value) => value.trim()))
  )
    throw new SettingsError("見出しの長さと列数を確かめてください");
  const [employees, storedAliases, settings] = await Promise.all([
    employeesOf(db, month),
    db.attendanceAlias.findMany({ where: { employee: { payrollReady: true } } }),
    db.payrollSettings.findUnique({ where: { id: 1 } }),
  ]);
  const decisions = decisionHeaders(headers, data);
  const { mapping, template } = mappingFor(
    headers,
    decisions,
    options.mapping,
    settings?.attendanceMapping,
  );
  const registered = new Map<string, number>();
  const registeredMinutes = new Map<string, { paid: number; worked: number }>();
  if (!mapping.fields.paidLeaveDays.length || !mapping.fields.paidLeaveMinutes.length) {
    const company = await db.company.findFirst({
      select: { paidLeaveEnabled: true, attendanceEnabled: true },
    });
    if (company?.paidLeaveEnabled && !company.attendanceEnabled) {
      const workSettings = await settingsOf(db);
      const { offset } = await payMonthFor(db, month, workSettings);
      const period = workPeriod(shiftYearMonth(month, -offset), workSettings.wageClosingDay);
      const today = todayInJapan();
      const days = await db.attendanceDay.findMany({
        where: {
          workDate: {
            gte: toDbDate(period.start),
            lte: toDbDate(period.end > today ? today : period.end),
          },
          OR: [
            { leave: { in: ["paid_leave", "half_paid_leave"] } },
            { leaveMinutes: { gt: 0 } },
            { leave: "special_leave", specialLeavePaid: true },
          ],
        },
        select: {
          employeeId: true,
          leave: true,
          leaveMinutes: true,
          employee: { select: { workTerms: true } },
        },
      });
      for (const day of days) {
        if (!mapping.fields.paidLeaveDays.length) {
          const amount = day.leave === "special_leave" ? 1 : paidDays(day.leave);
          registered.set(day.employeeId, (registered.get(day.employeeId) ?? 0) + amount);
        }
        if (!mapping.fields.paidLeaveMinutes.length && day.leaveMinutes) {
          const terms = effectiveTerms(workSettings, day.employee.workTerms);
          const scheduled = terms.endMinutes - terms.startMinutes - terms.breakMinutes;
          const minutes = Math.min(day.leaveMinutes, scheduled);
          const total = registeredMinutes.get(day.employeeId) ?? { paid: 0, worked: 0 };
          registeredMinutes.set(day.employeeId, {
            paid: total.paid + minutes,
            // Hours that fill the whole day leave nothing worked, so 出勤日数 does not hold the day.
            worked: total.worked + (minutes < scheduled ? minutes : 0),
          });
        }
      }
    }
  }
  const indices = new Map(headers.map((name, i) => [name, i]));
  const cells = (row: string[], key: Field) =>
    mapping.fields[key].map((name) => row[indices.get(name)!] ?? "");
  const active = data.flatMap((row, i) => {
    const name = nameKey(cells(row, "employee").join(" "));
    return (name ? TOTAL_ROW.test(name) : isGap(row)) ? [] : [{ row, i, name }];
  });
  const columns = headers.map((name, i) => ({
    name,
    values: data.slice(0, 3).map((row) => (row[i] ?? "").slice(0, 40)),
    first: active[0]?.row[i]?.slice(0, 40) ?? "",
    numeric: active.some(({ row }) => needsTimeFormat(row[i] ?? "")),
  }));
  const open = openItems(
    mapping,
    headers,
    decisions,
    new Set(columns.filter(({ numeric }) => numeric).map(({ name }) => name)),
  );
  const step =
    open.required.length || open.missing.length || open.ambiguous.length || open.timeFormat
      ? ("mapping" as const)
      : ("review" as const);
  const zeroFields = fields
    .filter(
      (key) =>
        !mapping.fields[key].length &&
        !requiredFields.includes(key) &&
        !["workedMinutes", "over60Minutes", "scheduledDays", "averageWorkMinutes"].includes(key),
    )
    .map((key) => attendanceFields[key]);
  const warnings = doubleCountWarnings(
    mapping,
    headers,
    active.map(({ row }) => row),
  );
  const needs = new Set<Field>();
  const known = new Map(storedAliases.map(({ name, employeeId }) => [name, employeeId]));
  const averageWorkMinutes = settings?.averageWorkMinutes ?? options.averageWorkMinutes;
  const rows =
    step === "mapping"
      ? []
      : active.map(({ row, i, name }) => {
          const exact = employees.filter((employee) => nameKey(employee.name) === name);
          const compact = employees.filter(
            (employee) => nameKey(employee.name).replace(/\s/g, "") === name.replace(/\s/g, ""),
          );
          const id =
            options.choices[i] ??
            (exact.length === 1
              ? exact[0]?.id
              : compact.length === 1
                ? compact[0]?.id
                : known.get(name));
          const employee = employees.find((entry) => entry.id === id);
          const result = readRow(
            (key) => cells(row, key),
            mapping.timeFormat,
            { ...options, averageWorkMinutes },
            needs,
            employee?.payType,
            registered.get(employee?.id ?? ""),
            registeredMinutes.get(employee?.id ?? ""),
          );
          if (!name) result.errors.unshift("従業員の名前が空です");
          else if (!employee) result.errors.unshift("台帳の従業員を選んでください");
          if (name.length > 200) result.errors.push("従業員の名前を 200 字以内にしてください");
          return {
            i,
            name,
            registeredLeave: registered.get(employee?.id ?? "") ?? 0,
            registeredMinutes: registeredMinutes.get(employee?.id ?? "")?.paid ?? 0,
            employeeId: employee?.id ?? null,
            employeeName: employee?.name ?? null,
            ...result,
          };
        });
  if (step === "review" && !rows.length) throw new SettingsError("勤怠を 1 行以上入力してください");
  for (const row of rows) {
    if (
      row.employeeId &&
      rows.some((other) => other !== row && other.employeeId === row.employeeId)
    )
      row.errors.push("同じ従業員が複数行にいます。1 人 1 行の月の集計を書き出してください");
  }
  const weekdays = settings?.weekdays ?? (await getPayrollSettings(db)).weekdays;
  return {
    month,
    columns,
    mapping,
    step,
    open,
    zeroFields: zeroFields.filter(
      (f) =>
        !options.usePaidLeave ||
        !(
          (f === attendanceFields.paidLeaveDays && rows.some((r) => r.registeredLeave)) ||
          (f === attendanceFields.paidLeaveMinutes && rows.some((r) => r.registeredMinutes))
        ),
    ),
    warnings,
    rows,
    skipped: data.length - active.length,
    needs: {
      scheduledDays: needs.has("scheduledDays"),
      averageWorkMinutes: needs.has("averageWorkMinutes") && !settings?.averageWorkMinutes,
    },
    decisions,
    template,
    // What the user confirms: saving stops when the settings or an alias changed it meanwhile.
    version: createHash("sha256")
      .update(
        JSON.stringify([
          month,
          options.usePaidLeave ?? false,
          rows.map(
            ({ name, employeeId, attendance, target, registeredLeave, registeredMinutes }) => [
              registeredMinutes,
              registeredLeave,
              target,
              wageKey(employees.find(({ id }) => id === employeeId)),
              name,
              employeeId,
              fields.map((key) => (key === "employee" ? null : attendance[key])),
            ],
          ),
        ]),
      )
      .digest("hex"),
    workdays: {
      previous: month === "0001-01" ? null : workdays(shiftYearMonth(month, -1), weekdays),
      current: workdays(month, weekdays),
    },
    employees: employees.map(({ id, name }) => ({ id, name })),
  };
}

export async function saveAttendance(
  db: Db,
  monthInput: unknown,
  bytes: Uint8Array,
  input: unknown,
  { actor }: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const options = inputSchema.parse(input);
    const { month, rows, step, needs, mapping, template, version } = await previewAttendance(
      tx,
      monthInput,
      bytes,
      options,
    );
    if (
      step === "mapping" ||
      (needs.scheduledDays && options.scheduledDays === undefined) ||
      (needs.averageWorkMinutes && !options.averageWorkMinutes)
    )
      throw new SettingsError("列の対応と不足している項目を確認してください");
    if (
      await tx.attendanceSummary.findFirst({
        where: {
          payMonth: month,
          source: "closing",
          employeeId: { in: rows.flatMap((row) => (row.employeeId ? [row.employeeId] : [])) },
        },
        select: { employeeId: true },
      })
    )
      throw new SettingsError("締めた勤怠があります。締めを解除してから取り込んでください");
    if (await tx.payrollRun.findUnique({ where: { payMonth: month }, select: { id: true } })) {
      throw new SettingsError("確定した支給の勤怠は変更できません");
    }
    if (rows.some(({ errors, employeeId }) => errors.length || !employeeId)) {
      throw new SettingsError("勤怠の行の誤りを直してから取り込んでください");
    }
    if (options.confirmed !== version) {
      throw new SettingsError(
        "確認した後に、給与の設定か従業員の対応が変わりました。内容をもう一度確認してください",
      );
    }
    for (const { name, employeeId, employeeName, attendance } of rows) {
      if (!employeeId) continue;
      await tx.attendanceSummary.upsert({
        where: { payMonth_employeeId: { payMonth: month, employeeId } },
        create: { payMonth: month, employeeId, ...attendance },
        update: { ...attendance, source: "csv", workedDays: null },
      });
      if (name !== nameKey(employeeName ?? ""))
        await tx.attendanceAlias.upsert({
          where: { name },
          create: { name, employeeId },
          update: { employeeId },
        });
    }
    const settings = await tx.payrollSettings.findUnique({ where: { id: 1 } });
    const previous = mappingSchema.safeParse(settings?.attendanceMapping).data;
    const mappingChanged = !template && !sameMapping(previous, mapping);
    const update = {
      ...(mappingChanged ? { attendanceMapping: { ...mapping } } : {}),
      ...(needs.averageWorkMinutes && !settings?.averageWorkMinutes
        ? { averageWorkMinutes: options.averageWorkMinutes }
        : {}),
    };
    if (Object.keys(update).length)
      await tx.payrollSettings.upsert({ where: { id: 1 }, create: { id: 1, ...update }, update });
    await appendAuditLog(tx, {
      actor,
      action: "attendance_summary.import",
      entity: "attendance_summary",
      entityId: month,
      after: { count: rows.length, mappingChanged },
    });
    const ids = rows.map(({ employeeId }) => employeeId);
    const employees = await tx.employee.findMany({
      where: { payrollReady: true, id: { in: ids.filter((id) => id !== null) } },
    });
    const amounts = employees.map((row) => {
      const { calculatedBase, calculatedCommute } = calculatedAmounts(
        toEmployeeRecord(row),
        rows.find((item) => item.employeeId === row.id)?.attendance,
      );
      return {
        id: row.id,
        base: calculatedBase?.toString(),
        commute: calculatedCommute?.toString(),
      };
    });
    return { count: rows.length, ids, amounts };
  });
}

export async function attendanceTemplate(db: Db, monthInput: unknown) {
  const month = monthField.parse(monthInput);
  const employees = await employeesOf(db, month);
  const cell = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  return (
    "\uFEFF" +
    [
      ATTENDANCE_COLUMNS,
      ...employees.map(({ name }) => [name, "", "", "", "0", "0", "0", "0", "0", ""]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n") +
    "\r\n"
  );
}

export function attendanceAdjustments(
  month: YearMonth,
  basePay: Money,
  attendance: AttendanceInput,
  allowances: readonly (AllowanceAmount & { attendanceTreatment: string })[],
  proration: Proration,
  wage?: WageTerms,
  calculation?: ReturnType<typeof calculateWage>,
  deductionBasis?: Money,
) {
  const basis = allowances
    .filter(({ attendanceTreatment }) => attendanceTreatment === "basis")
    .reduce((total, { amount }) => total + amount, wage ? 0n : basePay);
  const fixed = allowances
    .filter(({ attendanceTreatment }) => attendanceTreatment === "fixed_overtime")
    .reduce((total, { amount }) => total + prorate(amount, proration), 0n);
  const result = calculateAttendance(month, attendance, basis, fixed, wage, deductionBasis);
  const line = (
    id: string,
    name: string,
    amount: Money,
    kind: AllowanceAmount["kind"],
  ): AllowanceAmount => ({
    id,
    name,
    amount,
    kind,
    taxable: true,
    fixed: false,
    socialInsurance: true,
    employmentInsurance: true,
  });
  const adjustments = [
    ...(calculation?.paidLeave
      ? [line("attendance-leave", "有給休暇", calculation.paidLeave, "payment")]
      : []),
    line("attendance-overtime", "時間外等", result.premium, "payment"),
    ...(wage?.payType === "hourly"
      ? []
      : [
          line(
            "attendance-absence",
            wage ? "遅刻早退" : "欠勤・遅刻早退",
            result.deduction,
            "deduction",
          ),
        ]),
  ];
  const yen = (amount: Money) => `${formatYen(amount)} 円`;
  const hours = (minutes: number) => `${Math.trunc(minutes / 60)} 時間 ${minutes % 60} 分`;
  const detail = [
    ...(wage && calculation
      ? [
          `${wage.payType === "hourly" ? "時給" : "日給"} ${yen(wage.unitPay)} × 基本給の対象 ${calculation.target.targetMinutes === null ? calculation.target.targetDays + " 日" + (attendance.workedLeaveMinutes ? " − " + hours(attendance.workedLeaveMinutes) : "") : hours(calculation.target.targetMinutes)} = ${yen(calculation.basePay)}`,
          ...(calculation.paidLeave
            ? [
                `有給休暇 ${[
                  attendance.paidLeaveDays ? `${attendance.paidLeaveDays} 日` : "",
                  attendance.paidLeaveMinutes ? hours(attendance.paidLeaveMinutes) : "",
                ]
                  .filter(Boolean)
                  .join(" ＋ ")} = ${yen(calculation.paidLeave)}`,
              ]
            : []),
          `割増の基礎 ${yen(wage.unitPay)} ÷ ${hours(wage.payType === "hourly" ? 60 : wage.dailyWorkMinutes)} ＋ ${yen(basis)} ÷ 月平均所定労働 ${hours(attendance.averageWorkMinutes)}`,
        ]
      : [`割増の基礎 ${yen(basis)} ÷ 月平均所定労働 ${hours(attendance.averageWorkMinutes)}`]),
    ...(attendance.withinMinutes && wage?.payType !== "hourly"
      ? [`法定内残業 ${hours(attendance.withinMinutes)}（100%） ${yen(result.within)}`]
      : []),
    `時間外 ${hours(attendance.overtimeMinutes)}（${result.rates.overtime}%・60 時間超 ${result.rates.over60}%） ${yen(result.overtime)}`,
    `固定残業代 ${yen(fixed)} · 追加 ${yen(result.overtimeDifference)}`,
    `法定休日 ${hours(attendance.holidayMinutes)}（${result.rates.holiday}%） ${yen(result.holiday)}`,
    `深夜 ${hours(attendance.nightMinutes)}（${result.rates.night}%） ${yen(result.night)}`,
    ...(wage?.payType === "hourly"
      ? []
      : [
          `${wage ? "" : "欠勤 " + attendance.absentDays + " 日・"}遅刻早退 ${hours(attendance.latenessMinutes)} · 控除 ${yen(result.deduction)}`,
        ]),
  ];
  return { adjustments, detail };
}
