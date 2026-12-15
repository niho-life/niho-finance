import { decodeCsvBytes, parseCsvTable } from "@niho-finance/importers";
import {
  ATTENDANCE_COLUMNS,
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

const monthField = z.custom<YearMonth>(isYearMonth, "支給月を確認してください");
const aliasesField = z.record(z.string(), z.string().max(64));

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
const columnKey = (name: string) => name.normalize("NFKC").replace(/\s/g, "");
const day = (value: string) =>
  /^\d{1,2}$/.test(value.normalize("NFKC").trim()) ? Number(value.normalize("NFKC")) : -1;

export async function previewAttendance(
  db: Db,
  monthInput: unknown,
  bytes: Uint8Array,
  choicesInput: unknown,
) {
  const month = monthField.parse(monthInput);
  const choices = aliasesField.parse(choicesInput);
  const { text } = decodeCsvBytes(bytes);
  const [header, ...data] = parseCsvTable(text);
  if (data.length > 100) throw new SettingsError("一度に取り込めるのは 100 行までです");
  const headerKeys = header?.map(columnKey) ?? [];
  const indices = ATTENDANCE_COLUMNS.map((label) => headerKeys.indexOf(columnKey(label)));
  if (indices.some((index) => index < 0) || new Set(headerKeys).size !== headerKeys.length) {
    throw new SettingsError("ひな形と同じ列名を入れてください");
  }
  const [employees, storedAliases] = await Promise.all([
    employeesOf(db, month),
    db.attendanceAlias.findMany(),
  ]);
  const known = new Map(storedAliases.map(({ name, employeeId }) => [name, employeeId]));
  const rows = data.map((values, i) => {
    const cells = indices.map((index) => values[index] ?? "");
    const name = nameKey(cells[0] ?? "");
    const exact = employees.filter((employee) => nameKey(employee.name) === name);
    const id = Object.hasOwn(choices, String(i))
      ? choices[i]
      : exact.length === 1
        ? exact[0]?.id
        : known.get(name);
    const employee = employees.find((entry) => entry.id === id);
    const minutes = (column: number) => attendanceMinutes(cells[column] ?? "") ?? -1;
    const attendance: AttendanceInput = {
      scheduledDays: day(cells[1] ?? ""),
      attendedDays: day(cells[2] ?? ""),
      absentDays: day(cells[3] ?? ""),
      latenessMinutes: minutes(4),
      overtimeMinutes: minutes(5),
      holidayMinutes: minutes(6),
      nightMinutes: minutes(7),
      over60Minutes: minutes(8),
      averageWorkMinutes: minutes(9),
    };
    const errors = attendanceProblems(attendance);
    if (!employee || !name) errors.unshift("台帳の従業員を選んでください");
    return {
      i,
      name,
      employeeId: employee?.id ?? null,
      employeeName: employee?.name ?? null,
      attendance,
      errors,
    };
  });
  const counts = new Map<string, number>();
  for (const { employeeId } of rows) {
    if (employeeId) counts.set(employeeId, (counts.get(employeeId) ?? 0) + 1);
  }
  for (const { employeeId, errors } of rows) {
    if (employeeId && (counts.get(employeeId) ?? 0) > 1) errors.push("同じ従業員が複数行にいます");
  }
  if (!rows.length) throw new SettingsError("勤怠を 1 行以上入力してください");
  return { month, rows, employees: employees.map(({ id, name }) => ({ id, name })) };
}

export async function saveAttendance(
  db: Db,
  monthInput: unknown,
  bytes: Uint8Array,
  choices: unknown,
  { actor }: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const { month, rows } = await previewAttendance(tx, monthInput, bytes, choices);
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
    await appendAuditLog(tx, {
      actor,
      action: "attendance_summary.import",
      entity: "attendance_summary",
      entityId: month,
      after: { count: rows.length },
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
    `時間外 ${hours(attendance.overtimeMinutes)}（${result.rates.overtime}%・60 時間超 ${result.rates.over60}%） ${yen(result.overtime)}`,
    `固定残業代 ${yen(fixed)} · 追加 ${yen(result.overtimeDifference)}`,
    `法定休日 ${hours(attendance.holidayMinutes)}（${result.rates.holiday}%） ${yen(result.holiday)}`,
    `深夜 ${hours(attendance.nightMinutes)}（${result.rates.night}%） ${yen(result.night)}`,
    `欠勤 ${attendance.absentDays} 日・遅刻早退 ${hours(attendance.latenessMinutes)} · 控除 ${yen(result.deduction)}`,
  ];
  return { adjustments, detail };
}
