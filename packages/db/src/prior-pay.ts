import { createHash } from "node:crypto";
import {
  decodeCsvBytes,
  parseCsvTable,
  parseStatementDate,
  parseStatementAmount,
} from "@niho-finance/importers";
import { dateParts, lastDayOfMonth, type CalendarDate } from "@niho-finance/ledger";
import {
  ambiguousSocialTotal,
  attendanceDays,
  attendanceMinutes,
  priorColumns,
  priorFields,
  priorPayAliases,
  shiftYearMonth,
  yearMonthOf,
  type PriorCells,
  type PriorField,
  type PriorMapping,
  type YearMonth,
} from "@niho-finance/payroll";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { listEmployees, type EmployeeRecord } from "./payroll-employee";
import type { PriorPay } from "./prisma";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import type { ActorOptions } from "./journal";
import { enabledFeatures, featureColumns } from "./company-features";

export async function loadPriorPay(
  db: Db,
  scope: { employeeId?: string; year?: number; month?: YearMonth } = {},
) {
  const { year, month, employeeId } = scope;
  const paymentDate = month
    ? { gte: new Date(month + "-01"), lt: new Date(shiftYearMonth(month, 1) + "-01") }
    : year
      ? { gte: new Date(year + "-01-01"), lt: new Date(year + 1 + "-01-01") }
      : undefined;
  const rows = await db.priorPay.findMany({
    where: {
      deletedAt: null,
      employeeId,
      paymentDate,
    },
    orderBy: [{ paymentDate: "asc" }, { kind: "asc" }, { employeeId: "asc" }],
  });
  return rows.map((row) => {
    const paymentDate = fromDbDate(row.paymentDate);
    return {
      ...row,
      paymentDate,
      payMonth: yearMonthOf(paymentDate),
      fromMonth: row.fromMonth as YearMonth | null,
      kind: row.kind === "bonus" ? ("bonus" as const) : ("monthly" as const),
      startsOn: fromDbDateOrNull(row.startsOn),
      endsOn: fromDbDateOrNull(row.endsOn),
      employmentWages: row.employmentWages ?? row.taxablePay + row.nonTaxablePay,
      withholdingBase: row.taxablePay - row.socialInsurance - row.employmentInsurance,
    };
  });
}

export type PriorPayment = Awaited<ReturnType<typeof loadPriorPay>>[number];

export async function lockPayrollEmployees(tx: Tx, ids: string[]) {
  for (const id of [...new Set(ids)].sort())
    await tx.$queryRaw`SELECT id FROM employee WHERE id = ${id} FOR UPDATE`;
}

export async function assertAfterPriorPay(db: Db, ids: string[], month: YearMonth) {
  const prior = await loadPriorPay(db);
  const employees = new Set(ids);
  if (prior.some((p) => employees.has(p.employeeId) && p.payMonth >= month))
    throw new SettingsError("導入前の給与・賞与の月より後の支給月を選んでください", {
      field: "paymentDate",
    });
}

/** 30 people for a year, bonuses included, fit in one file. */
const MAX_ROWS = 1_000;

/** A line of the file without any of these is a month left empty in the template. */
const AMOUNT_FIELDS = [
  "taxablePay",
  "nonTaxablePay",
  "socialInsurance",
  "employmentInsurance",
  "withheld",
  "residentTax",
] as const satisfies readonly PriorField[];

type Edit = { id: string; version: number; reason: string };
export type PriorSource =
  | { csv: Uint8Array; mapping?: PriorMapping }
  | { paste: string; mapping?: PriorMapping }
  | { employeeId: string; cells: PriorCells; edit?: Edit };

function inputRows(source: PriorSource) {
  if ("cells" in source)
    return { rows: [{ line: 1, cells: source.cells }], columns: [], mapping: null, blank: 0 };
  let table: string[][];
  try {
    const text = "csv" in source ? decodeCsvBytes(source.csv).text : source.paste;
    table = parseCsvTable(text, "csv" in source ? "," : "\t", { rejectUnclosedQuote: true });
  } catch {
    throw new SettingsError("文字コードと引用符を確認してください");
  }
  const { headers, index, mapping: defaults } = priorColumns(table);
  const data = table.slice(index + 1);
  if (data.length > MAX_ROWS || table.some((row) => row.length > 200))
    throw new SettingsError("一度に取り込めるのは 1,000 行・200 列までです");
  const mapping = source.mapping ?? defaults;
  if (
    priorFields.some(
      (key) => key !== "employee" && key !== "socialInsurance" && mapping.fields[key].length > 1,
    )
  )
    throw new SettingsError("列の対応を確認してください");
  const used = priorFields.flatMap((key) => mapping.fields[key]);
  if (used.some((name) => !headers.includes(name)) || new Set(used).size !== used.length)
    throw new SettingsError("列の対応を確認してください");
  let blank = 0;
  const rows = data.flatMap((row, i) => {
    if (row.every((value) => !value.trim())) return [];
    if (row.slice(headers.length).some((value) => value.trim()))
      throw new SettingsError("見出しと列数を確認してください");
    const cells: PriorCells = {};
    for (const key of priorFields) {
      const values = mapping.fields[key].map((name) => row[headers.indexOf(name)] ?? "");
      if (key === "socialInsurance" && values.length > 1) {
        const amounts = values.filter((value) => value.trim()).map(parseStatementAmount);
        cells[key] = amounts.some((value) => value === null || value < 0n)
          ? "?"
          : amounts.length
            ? String(amounts.reduce<bigint>((total, value) => total + (value ?? 0n), 0n))
            : "";
      } else cells[key] = values.join(" ");
    }
    if (AMOUNT_FIELDS.every((key) => !cells[key]?.trim())) {
      blank += 1;
      return [];
    }
    return [{ line: index + i + 2, cells }];
  });
  const columns = headers.map((name, i) => ({
    name,
    values: data
      .map((row) => row[i] ?? "")
      .filter(Boolean)
      .slice(0, 2),
  }));
  return { rows, columns, mapping, blank };
}

const normalize = (text: string) => text.normalize("NFKC").trim().replace(/\s+/g, "");
function monthOf(text: string) {
  const value = normalize(text).replace(/年/, "-").replace(/月$/, "").replace(/[./]/g, "-");
  const match = /^(\d{4})-?(\d{1,2})$/.exec(value);
  return match
    ? parseStatementDate(`${match[1]}-${match[2]}-01`)
    : parseStatementDate(text + "1日");
}

function parseRow(
  cells: PriorCells,
  employee: EmployeeRecord | undefined,
  day: number,
  errors: string[],
  socialIncludesEmployment = false,
) {
  const value = (key: PriorField) => cells[key]?.trim() ?? "";
  const invalid = (key: PriorField) => errors.push(`${priorPayAliases[key][0]}を確認してください`);
  const amount = (key: PriorField) => {
    if (!value(key)) return null;
    const parsed = parseStatementAmount(value(key));
    if (parsed === null || parsed < 0n) {
      invalid(key);
      return null;
    }
    return parsed;
  };
  const count = (key: PriorField, max: number) => {
    const text = normalize(value(key));
    if (!text) return null;
    if (!/^\d+$/.test(text) || Number(text) > max) {
      invalid(key);
      return null;
    }
    return Number(text);
  };
  const time = (key: PriorField) => {
    if (!value(key)) return null;
    const minutes = attendanceMinutes(value(key));
    if (minutes === null || minutes > 31 * 1440) invalid(key);
    return minutes;
  };
  const date = (key: PriorField) => {
    if (!value(key)) return null;
    const parsed = parseStatementDate(value(key));
    if (!parsed) invalid(key);
    return parsed;
  };
  const month = monthOf(value("payMonth"));
  let paymentDate = date("paymentDate");
  if (
    value("payMonth") &&
    (!month || (paymentDate && yearMonthOf(month) !== yearMonthOf(paymentDate)))
  )
    invalid("payMonth");
  if (!paymentDate && month) {
    const { year, month: number } = dateParts(month);
    const last = dateParts(lastDayOfMonth(year, number)).day;
    paymentDate =
      `${yearMonthOf(month)}-${String(Math.min(last, day)).padStart(2, "0")}` as CalendarDate;
  }
  if (!paymentDate) invalid("paymentDate");
  const payMonth = paymentDate ? yearMonthOf(paymentDate) : null;
  const start = value("fromMonth");
  const first =
    start && payMonth
      ? monthOf(
          /^\d{1,2}月?$/.test(normalize(start))
            ? payMonth.slice(0, 4) + "-" + normalize(start)
            : start,
        )
      : null;
  const fromMonth = first ? yearMonthOf(first) : null;
  const kind = normalize(value("kind"));
  const bonus = kind === "賞与";
  if (kind && !bonus && !["給与", "月給", "月の給与"].includes(kind)) invalid("kind");
  if (
    start &&
    (!fromMonth ||
      bonus ||
      !payMonth ||
      fromMonth.slice(0, 4) !== payMonth.slice(0, 4) ||
      fromMonth >= payMonth)
  )
    invalid("fromMonth");
  const tax = normalize(value("taxColumn")).replace(/欄$/, "");
  if (tax && !["甲", "乙"].includes(tax)) invalid("taxColumn");
  const taxColumn = tax === "乙" ? "otsu" : "kou";
  const dependents = count("dependents", 999);
  if (taxColumn === "kou" && !value("dependents") && !fromMonth && !bonus) invalid("dependents");
  const taxablePay = amount("taxablePay");
  if (!value("taxablePay")) invalid("taxablePay");
  const workDays = value("workDays") ? attendanceDays(value("workDays")) : null;
  if (workDays === null && value("workDays")) invalid("workDays");
  const startsOn = date("startsOn"),
    endsOn = date("endsOn");
  if (Boolean(startsOn) !== Boolean(endsOn) || (startsOn && endsOn && startsOn > endsOn))
    invalid("endsOn");
  const monthly = {
    healthSmr: amount("healthSmr"),
    pensionSmr: amount("pensionSmr"),
    fixedPay: amount("fixedPay"),
    basisDays: count("basisDays", 31),
    workDays,
    workMinutes: time("workMinutes"),
    overtime: time("overtime"),
    holiday: time("holiday"),
    night: time("night"),
    startsOn,
    endsOn,
  };
  const nonTaxablePay = amount("nonTaxablePay") ?? 0n;
  const residentTax = amount("residentTax") ?? 0n;
  const employmentWages = amount("employmentWages");
  if ((bonus || fromMonth) && Object.values(monthly).some((v) => v !== null))
    errors.push("月別の給与に限る項目があります");
  if (bonus && (nonTaxablePay || residentTax || employmentWages !== null))
    errors.push("賞与の支給額・本人負担・源泉を確認してください");
  if (!employee) errors.push("従業員を特定できません");
  const employmentInsurance = amount("employmentInsurance") ?? 0n;
  const socialTotal = amount("socialInsurance") ?? 0n;
  if (socialIncludesEmployment && socialTotal < employmentInsurance)
    errors.push("社会保険料の合計が雇用保険料より少ない額です");
  const fields = {
    taxablePay: taxablePay ?? 0n,
    nonTaxablePay,
    residentTax,
    employmentWages,
    socialInsurance: socialIncludesEmployment ? socialTotal - employmentInsurance : socialTotal,
    employmentInsurance,
    withheld: amount("withheld") ?? 0n,
    memo: value("memo"),
    ...monthly,
  };
  if (!paymentDate || !payMonth || !employee) return null;
  return {
    ...fields,
    employeeId: employee.id,
    kind: bonus ? ("bonus" as const) : ("monthly" as const),
    paymentDate,
    payMonth,
    fromMonth,
    taxColumn,
    dependents: taxColumn === "kou" ? dependents : null,
  };
}

async function confirmedMonths(db: Db) {
  return db.$queryRaw<{ employeeId: string; month: string }[]>`
 SELECT item->>'employeeId' AS "employeeId", run.pay_month AS month
 FROM (SELECT pay_month, pay_entry_id, items FROM payroll_run
 UNION ALL SELECT pay_month, pay_entry_id, items FROM payroll_bonus_run) run
 JOIN journal_entry entry ON entry.id = run.pay_entry_id AND entry.status = 'posted'
 CROSS JOIN LATERAL jsonb_array_elements(run.items) item
 ORDER BY run.pay_month`;
}

type Covered = { payMonth: YearMonth; fromMonth: YearMonth | null };
function coveredMonths(p: Covered): YearMonth[] {
  const months: YearMonth[] = [];
  for (let month = p.fromMonth ?? p.payMonth; month <= p.payMonth; month = shiftYearMonth(month, 1))
    months.push(month);
  return months;
}

/** The months without a record between the first 給与 of a year and its last, or the first confirmed one. */
function missingMonths(rows: Covered[], confirmed?: YearMonth): YearMonth[] {
  const covered = new Set(rows.flatMap(coveredMonths));
  const [first] = [...covered].sort();
  if (!first) return [];
  const end =
    confirmed?.slice(0, 4) === first.slice(0, 4) ? confirmed : [...covered].sort().at(-1)!;
  const months: YearMonth[] = [];
  for (let month = first; month < end; month = shiftYearMonth(month, 1))
    if (!covered.has(month)) months.push(month);
  return months;
}

/**
 * Each person's 導入前の給与 (`months`, `null` without any) and whether they still need it
 * (`missing`): employed before the first confirmed pay of its year. Someone hired that year may
 * have been paid first in the month after.
 */
export async function loadPriorPayPeople(db: Db) {
  const [employees, prior, confirmed] = await Promise.all([
    listEmployees(db),
    loadPriorPay(db),
    confirmedMonths(db),
  ]);
  const current = yearMonthOf(todayInJapan());
  return employees.flatMap((employee) => {
    const rows = prior.filter((p) => p.employeeId === employee.id);
    if (!employee.isActive && !rows.length) return [];
    const confirmedFirst = confirmed.find((p) => p.employeeId === employee.id)?.month as
      YearMonth | undefined;
    const first = confirmedFirst ?? current;
    const january = `${first.slice(0, 4)}-01` as YearMonth;
    const hired = employee.hiredOn ? yearMonthOf(employee.hiredOn) : null;
    const from = hired && hired > january ? hired : january;
    const through = confirmedFirst ? shiftYearMonth(first, -1) : current;
    const sum = (key: "taxablePay" | "socialInsurance" | "employmentInsurance" | "withheld") =>
      rows.reduce((total, row) => total + row[key], 0n);
    return [
      {
        employee,
        rows: rows.length,
        firstMonth: rows.map((p) => p.fromMonth ?? p.payMonth).sort()[0] ?? null,
        lastMonth: rows.at(-1)?.payMonth ?? null,
        taxablePay: sum("taxablePay"),
        socialInsurance: sum("socialInsurance") + sum("employmentInsurance"),
        withheld: sum("withheld"),
        gaps: [...new Set(rows.map((p) => p.payMonth.slice(0, 4)))].flatMap((year) =>
          missingMonths(
            rows.filter((p) => p.kind === "monthly" && p.payMonth.startsWith(year)),
            confirmedFirst,
          ),
        ),
        missing: !rows.length && (from === hired ? shiftYearMonth(from, 1) : from) < first,
        from,
        through,
      },
    ];
  });
}

const TEMPLATE_FIELDS = [
  "employee",
  "payMonth",
  "taxablePay",
  "nonTaxablePay",
  "socialInsurance",
  "employmentInsurance",
  "withheld",
  "residentTax",
  "taxColumn",
  "dependents",
] as const satisfies readonly PriorField[];

/** ひな形: a line for each month without a record, of the people who still need it (or everyone). */
export async function priorPayTemplate(db: Db) {
  const people = await loadPriorPayPeople(db);
  const missing = people.filter((person) => person.missing);
  const lines = (missing.length ? missing : people).flatMap(({ employee, from, through }) => {
    const months: YearMonth[] = [];
    for (let month = from; month <= through; month = shiftYearMonth(month, 1)) months.push(month);
    return months.map((month): PriorCells => ({
      employee: employee.name,
      payMonth: month,
      taxColumn: employee.taxColumn === "otsu" ? "乙" : "甲",
      dependents: employee.taxColumn === "otsu" ? "" : String(employee.dependents),
    }));
  });
  const cell = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  return (
    "\uFEFF" +
    [
      TEMPLATE_FIELDS.map((key) => priorPayAliases[key][0]!),
      ...lines.map((cells) => TEMPLATE_FIELDS.map((key) => cells[key] ?? "")),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n") +
    "\r\n"
  );
}

async function checkEnabled(db: Db) {
  if (!enabledFeatures(await db.company.findFirst({ select: featureColumns })).payroll)
    throw new SettingsError("給与の設定を確認してください");
}

export async function previewPriorPay(db: Db, source: PriorSource) {
  await checkEnabled(db);
  const input = inputRows(source);
  const edit = "cells" in source ? source.edit : undefined;
  const [employees, prior, confirmed, years, declarations, latest] = await Promise.all([
    listEmployees(db),
    loadPriorPay(db),
    confirmedMonths(db),
    db.payrollYearEnd.findMany({ select: { employeeId: true, year: true } }),
    db.payrollYearEndDeclaration.findMany({
      select: { employeeId: true, year: true, declarations: true },
    }),
    db.payrollRun.findFirst({ orderBy: { payMonth: "desc" }, select: { paymentDate: true } }),
  ]);
  const day = latest ? dateParts(fromDbDate(latest.paymentDate)).day : 25;
  const old = prior.find((row) => row.id === edit?.id);
  const today = todayInJapan();
  const socialTotal = input.mapping && ambiguousSocialTotal(input.mapping);
  const includesEmployment = input.mapping?.socialTotalIncludesEmployment;
  const rows = input.rows.map(({ line, cells }) => {
    const errors: string[] = [],
      warnings: string[] = [];
    const matches = employees.filter((e) =>
      "cells" in source
        ? e.id === source.employeeId
        : normalize(e.name) === normalize(cells.employee ?? ""),
    );
    const employee = matches.length === 1 ? matches[0] : undefined;
    const data = parseRow(cells, employee, day, errors, Boolean(socialTotal && includesEmployment));
    if (edit && (!old || old.version !== edit.version || old.employeeId !== employee?.id))
      errors.push("記録が変わりました。読み直してください");
    if (edit && !edit.reason.trim()) errors.push("訂正理由を入力してください");
    if (data && employee) {
      const { employeeId, payMonth, paymentDate, fromMonth } = data;
      const year = Number(payMonth.slice(0, 4));
      if (
        paymentDate > today ||
        (employee.hiredOn && paymentDate < employee.hiredOn) ||
        (employee.hiredOn && (fromMonth ?? payMonth) < yearMonthOf(employee.hiredOn)) ||
        // The last pay may come in the month after leaving.
        (employee.leftOn && payMonth > shiftYearMonth(yearMonthOf(employee.leftOn), 1))
      )
        errors.push("支給期間外です");
      if (confirmed.some((p) => p.employeeId === employeeId && p.month <= payMonth))
        errors.push("確定支給・賞与の月より前を選んでください");
      if (
        years.some(
          (y) =>
            y.employeeId === employeeId &&
            (y.year === year || (old && y.year === dateParts(old.paymentDate).year)),
        )
      )
        errors.push("年末調整が確定済みです");
      if (
        declarations.some(
          (d) =>
            d.employeeId === employeeId &&
            d.year === year &&
            d.declarations &&
            typeof d.declarations === "object" &&
            "previousEmployer" in d.declarations &&
            d.declarations.previousEmployer,
        )
      )
        warnings.push("前職分に入力があります");
    }
    return { line, cells, name: employee?.name ?? cells.employee ?? "", data, errors, warnings };
  });
  const summaries = new Map<
    string,
    {
      name: string;
      months: Set<string>;
      taxablePay: bigint;
      socialInsurance: bigint;
      withheld: bigint;
    }
  >();
  for (const row of rows) {
    const p = row.data;
    if (!p) continue;
    const overlaps = (
      other: Pick<PriorPayment, "employeeId" | "kind" | "fromMonth" | "payMonth">,
    ) =>
      other.employeeId === p.employeeId &&
      other.kind === p.kind &&
      (other.fromMonth ?? other.payMonth) <= p.payMonth &&
      (p.fromMonth ?? p.payMonth) <= other.payMonth;
    if (
      prior.some((other) => other.id !== old?.id && overlaps(other)) ||
      rows.some((other) => other !== row && other.data && overlaps(other.data))
    )
      row.errors.push("同じ月の記録が重なっています");
    const sum = summaries.get(p.employeeId) ?? {
      name: row.name,
      months: new Set<string>(),
      taxablePay: 0n,
      socialInsurance: 0n,
      withheld: 0n,
    };
    for (const month of coveredMonths(p)) sum.months.add(month);
    sum.taxablePay += p.taxablePay;
    sum.socialInsurance += p.socialInsurance + p.employmentInsurance;
    sum.withheld += p.withheld;
    summaries.set(p.employeeId, sum);
  }
  // Once per person and year. A record typed in one by one is not told: the list shows the gaps.
  const checked = new Set<string>();
  for (const { data, warnings } of "cells" in source ? [] : rows) {
    if (data?.kind !== "monthly") continue;
    const year = data.payMonth.slice(0, 4);
    const key = `${data.employeeId}:${year}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const gaps = missingMonths(
      [...prior, ...rows.flatMap((row) => (row.data ? [row.data] : []))].filter(
        (p) =>
          p.employeeId === data.employeeId && p.kind === "monthly" && p.payMonth.startsWith(year),
      ),
      confirmed.find((p) => p.employeeId === data.employeeId && p.month.startsWith(year))?.month as
        YearMonth | undefined,
    );
    if (gaps.length)
      warnings.push(
        `${gaps.map((month) => Number(month.slice(5))).join("・")} 月の給与がありません`,
      );
  }
  const totals = [...summaries].map(([employeeId, { months, ...sum }]) => ({
    employeeId,
    ...sum,
    months: months.size,
  }));
  const months = new Set([...summaries.values()].flatMap((s) => [...s.months])).size;
  const version = createHash("sha256")
    .update(JSON.stringify(toAuditJson({ rows, totals, edit, old, mapping: input.mapping })))
    .digest("hex");
  return {
    rows,
    totals,
    months,
    columns: input.columns,
    mapping: input.mapping,
    /** The column of 社会保険料 to be asked about: does it have 雇用保険料 in it? */
    socialTotal,
    notices: [input.blank ? `金額のない ${input.blank} 行を除きました` : null].filter(
      (notice) => notice !== null,
    ),
    version,
    ready:
      rows.length > 0 &&
      (!socialTotal || includesEmployment !== undefined) &&
      rows.every((r) => r.data && !r.errors.length),
  };
}

function history(old: PriorPay, reason: string) {
  if (!reason.trim()) throw new SettingsError("理由を入力してください");
  const { history, ...previous } = old;
  if (!Array.isArray(history)) throw new SettingsError("変更履歴を確認してください");
  return toAuditJson([...history, { previous, reason: reason.trim() }]);
}

export async function savePriorPay(
  db: Db,
  source: PriorSource,
  version: string,
  { actor }: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const edit = "cells" in source ? source.edit : undefined;
    await lockPayrollEmployees(
      tx,
      "cells" in source
        ? [source.employeeId]
        : (await tx.employee.findMany({ where: { payrollReady: true }, select: { id: true } })).map(
            (e) => e.id,
          ),
    );
    const preview = await previewPriorPay(tx, source);
    if (preview.version !== version)
      throw new SettingsError("確認した内容が変わりました。読み直してください");
    if (!preview.ready) throw new SettingsError("行の誤りを直してから登録してください");
    const targets = [];
    for (const row of preview.rows) {
      const { paymentDate, startsOn, endsOn, payMonth, ...fields } = row.data!;
      const data = {
        ...fields,
        paymentDate: toDbDate(paymentDate),
        startsOn: startsOn ? toDbDate(startsOn) : null,
        endsOn: endsOn ? toDbDate(endsOn) : null,
      };
      if (edit) {
        const old = await tx.priorPay.findUniqueOrThrow({ where: { id: edit.id } });
        await tx.priorPay.update({
          where: { id: old.id },
          data: { ...data, version: { increment: 1 }, history: history(old, edit.reason) },
        });
        targets.push({ employeeId: old.employeeId, paymentDate: fromDbDate(old.paymentDate) });
      } else await tx.priorPay.create({ data: { id: newId(), ...data } });
      targets.push({ employeeId: data.employeeId, paymentDate });
    }
    await appendAuditLog(tx, {
      actor,
      entity: "prior_pay",
      action: edit ? "prior_pay.update" : "prior_pay.create",
      after: { count: preview.rows.length, targets },
    });
    return { count: preview.rows.length };
  });
}

export async function deletePriorPay(db: Db, edit: Edit, { actor }: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await checkEnabled(tx);
    const old = await tx.priorPay.findUniqueOrThrow({ where: { id: edit.id } });
    await lockPayrollEmployees(tx, [old.employeeId]);
    if (old.version !== edit.version || old.deletedAt)
      throw new SettingsError("記録が変わりました。読み直してください");
    const paymentDate = fromDbDate(old.paymentDate);
    if (
      await tx.payrollYearEnd.findUnique({
        where: {
          year_employeeId: { year: dateParts(paymentDate).year, employeeId: old.employeeId },
        },
      })
    )
      throw new SettingsError("年末調整が確定済みです");
    await tx.priorPay.update({
      where: { id: old.id },
      data: {
        deletedAt: new Date(),
        version: { increment: 1 },
        history: history(old, edit.reason),
      },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "prior_pay",
      action: "prior_pay.delete",
      after: { count: 1, targets: [{ employeeId: old.employeeId, paymentDate }] },
    });
    return { count: 1 };
  });
}
