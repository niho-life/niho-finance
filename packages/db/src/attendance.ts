import { decodeCsvBytes, parseCsvTable } from "@niho-finance/importers";
import {
  ATTENDANCE_COLUMNS,
  attendanceDays,
  attendanceNotices,
  attendanceFields,
  attendanceHeaders,
  ambiguousHeaders,
  doubleCountWarnings,
  fields,
  headerRow,
  needsTimeFormat,
  requiredFields,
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
  employedInPayMonth,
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
import { fromDbDateOrNull } from "./dates";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./journal";
import { lockSettings, runInTransaction } from "./transaction";

import type { AttendanceSummary } from "./generated/prisma/client";
import { getPayrollSettings } from "./payroll-settings";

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
  choices: z.record(z.string().regex(/^\d{1,2}$/), z.string().max(64)),
  mapping: mappingSchema.optional(),
  scheduledDays: z.number().min(0).max(31).multipleOf(0.5).optional(),
  averageWorkMinutes: z.number().int().min(1).max(MINUTES_PER_MONTH).optional(),
});

async function employeesOf(db: Db, month: YearMonth) {
  return (
    await db.employee.findMany({
      where: { kind: "employee", isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, hiredOn: true, leftOn: true },
    })
  ).filter(({ hiredOn, leftOn }) =>
    employedInPayMonth(fromDbDateOrNull(leftOn), month, fromDbDateOrNull(hiredOn)),
  );
}

const nameKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ");
function mappingFor(headers: string[], explicit: AttendanceMapping | undefined, stored: unknown) {
  const template = templateMapping(headers);
  const previous = mappingSchema.safeParse(stored).data;
  const mapping = explicit ?? template ?? previous ?? suggestMapping(headers);
  const missing: Field[] = [];
  if (
    explicit &&
    [...Object.values(explicit.fields).flat(), ...explicit.ignored].some(
      (name) => !headers.includes(name),
    )
  )
    throw new SettingsError("CSV にある列を選んでください");
  if (mapping === previous && previous) {
    for (const key of fields) {
      if (previous.fields[key].some((name) => !headers.includes(name))) {
        previous.fields[key] = [];
        missing.push(key);
      }
    }
    previous.ignored = previous.ignored.filter((name) => headers.includes(name));
  }
  const used = Object.values(mapping.fields).flat();
  if (mapping.ignored.some((name) => used.includes(name)))
    throw new SettingsError("使う列と使わない列を確かめてください");
  return { mapping, missing, template: !!template, used };
}

type ImportInput = z.infer<typeof inputSchema>;
function readRow(
  cells: (key: Field) => string[],
  format: AttendanceMapping["timeFormat"],
  input: ImportInput,
  needs: Set<Field>,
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
    paidLeaveDays: sum("paidLeaveDays"),
    scheduledDays: defaulted("scheduledDays"),
    averageWorkMinutes: defaulted("averageWorkMinutes"),
    paidLeaveMinutes: sum("paidLeaveMinutes"),
    latenessMinutes: sum("latenessMinutes"),
    workedMinutes: cells("workedMinutes").length ? sum("workedMinutes") : null,
    withinMinutes: sum("withinMinutes"),
    overtimeMinutes,
    over60Minutes: cells("over60Minutes").length
      ? sum("over60Minutes")
      : Math.max(overtimeMinutes - 3600, 0),
    holidayMinutes: sum("holidayMinutes"),
    nightMinutes: sum("nightMinutes"),
  };
  if (!errors.length) {
    // Validate independent fields even while the shared values are missing.
    const pendingDays = empty("scheduledDays") && input.scheduledDays === undefined;
    const pendingAverage = empty("averageWorkMinutes") && input.averageWorkMinutes === undefined;
    errors.push(
      ...attendanceProblems({
        ...attendance,
        scheduledDays: pendingDays ? 31 : attendance.scheduledDays,
        averageWorkMinutes: pendingAverage ? 1 : attendance.averageWorkMinutes,
      }),
    );
  }
  return { attendance, errors, notices: errors.length ? [] : attendanceNotices(attendance) };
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
    db.attendanceAlias.findMany(),
    db.payrollSettings.findUnique({ where: { id: 1 } }),
  ]);
  const { mapping, missing, template, used } = mappingFor(
    headers,
    options.mapping,
    settings?.attendanceMapping,
  );

  const ambiguousColumns = ambiguousHeaders(headers, data);
  const ambiguous = ambiguousColumns.filter(
    (name) => !used.includes(name) && !mapping.ignored.includes(name),
  );
  const required = requiredFields.filter((key) => !mapping.fields[key].length);
  const indices = new Map(headers.map((name, i) => [name, i]));
  const cells = (row: string[], key: Field) =>
    mapping.fields[key].map((name) => row[indices.get(name)!] ?? "");
  const names = data.map((row) => nameKey(cells(row, "employee").join(" ")));
  const active = data.flatMap((row, i) => {
    const name = names[i];
    return name && !["合計", "総計", "平均", "計"].includes(name) ? [{ row, i, name }] : [];
  });
  const columns = headers.map((name, i) => ({
    name,
    values: data.slice(0, 3).map((row) => (row[i] ?? "").slice(0, 40)),
    first: active[0]?.row[i]?.slice(0, 40) ?? "",
    numeric: active.some(({ row }) => needsTimeFormat(row[i] ?? "")),
  }));
  const timeFormat =
    mapping.timeFormat === null &&
    timeFields.some((key) =>
      mapping.fields[key].some((name) => columns[indices.get(name)!]?.numeric),
    );
  const open = { required, missing, ambiguous, timeFormat };
  const step =
    required.length || missing.length || ambiguous.length || timeFormat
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
          );
          if (!employee) result.errors.unshift("台帳の従業員を選んでください");
          if (name.length > 200) result.errors.push("従業員の名前を 200 字以内にしてください");
          return {
            i,
            name,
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
    zeroFields,
    warnings,
    rows,
    skipped: data.length - active.length,
    needs: {
      scheduledDays: needs.has("scheduledDays"),
      averageWorkMinutes: needs.has("averageWorkMinutes") && !settings?.averageWorkMinutes,
    },
    ambiguousHeaders: ambiguousColumns,
    template,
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
    const { month, rows, step, needs, mapping, template } = await previewAttendance(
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
    if (await tx.payrollRun.findUnique({ where: { payMonth: month }, select: { id: true } })) {
      throw new SettingsError("確定した支給の勤怠は変更できません");
    }
    if (rows.some(({ errors, employeeId }) => errors.length || !employeeId)) {
      throw new SettingsError("勤怠の行の誤りを直してから取り込んでください");
    }
    for (const { name, employeeId, employeeName, attendance } of rows) {
      if (!employeeId) continue;
      await tx.attendanceSummary.upsert({
        where: { payMonth_employeeId: { payMonth: month, employeeId } },
        create: { payMonth: month, employeeId, ...attendance },
        update: attendance,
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
    const mappingChanged = !template && JSON.stringify(previous) !== JSON.stringify(mapping);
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
    return { count: rows.length, ids: rows.map(({ employeeId }) => employeeId) };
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
) {
  const basis = allowances
    .filter(({ attendanceTreatment }) => attendanceTreatment === "basis")
    .reduce((total, { amount }) => total + amount, basePay);
  const fixed = allowances
    .filter(({ attendanceTreatment }) => attendanceTreatment === "fixed_overtime")
    .reduce((total, { amount }) => total + prorate(amount, proration), 0n);
  const result = calculateAttendance(month, attendance, basis, fixed);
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
    line("attendance-overtime", "時間外等", result.premium, "payment"),
    line("attendance-absence", "欠勤・遅刻早退", result.deduction, "deduction"),
  ];
  const yen = (amount: Money) => `${formatYen(amount)} 円`;
  const hours = (minutes: number) => `${Math.trunc(minutes / 60)} 時間 ${minutes % 60} 分`;
  const detail = [
    `割増の基礎 ${yen(basis)} ÷ 月平均所定労働 ${hours(attendance.averageWorkMinutes)}`,
    ...(attendance.withinMinutes
      ? [`法定内残業 ${hours(attendance.withinMinutes)}（100%） ${yen(result.within)}`]
      : []),
    `時間外 ${hours(attendance.overtimeMinutes)}（${result.rates.overtime}%・60 時間超 ${result.rates.over60}%） ${yen(result.overtime)}`,
    `固定残業代 ${yen(fixed)} · 追加 ${yen(result.overtimeDifference)}`,
    `法定休日 ${hours(attendance.holidayMinutes)}（${result.rates.holiday}%） ${yen(result.holiday)}`,
    `深夜 ${hours(attendance.nightMinutes)}（${result.rates.night}%） ${yen(result.night)}`,
    `欠勤 ${attendance.absentDays} 日・遅刻早退 ${hours(attendance.latenessMinutes)} · 控除 ${yen(result.deduction)}`,
  ];
  return { adjustments, detail };
}
