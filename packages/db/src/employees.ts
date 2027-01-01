import { enabledFeatures, featureColumns } from "./company-features";
import { createHash } from "node:crypto";
import { decodeCsvBytes, isBlankRow, parseCsvTable } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { features } from "./features";
import type { Feature } from "./features/types";
import { assertEmployeeLeave } from "./paid-leave-records";
import { newId } from "./ids";
import { enumField, idField, optionalDate, requiredDate, requiredText } from "./schema-fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { normalizeUserEmail, userEmailField } from "./user-schemas";
import { canHandlePayroll, createUser, updateUser } from "./users";

const employeeInput = z
  .strictObject({
    name: requiredText("名前", 100),
    kind: enumField("区分", ["employee", "officer"]),
    hiredOn: requiredDate("入社日"),
    leftOn: optionalDate("退職日"),
    email: z.preprocess(
      (value) => (value === "" || value === null || value === undefined ? null : value),
      userEmailField.nullable(),
    ),
  })
  .refine(({ hiredOn, leftOn }) => !leftOn || hiredOn <= leftOn, {
    path: ["leftOn"],
    message: "退職日は入社日以降にしてください",
  });

type Input = z.output<typeof employeeInput>;
type Options = { actor: string; role: "owner" | "accountant" };
const select = {
  id: true,
  name: true,
  kind: true,
  hiredOn: true,
  leftOn: true,
  isActive: true,
  payrollReady: true,
  user: { select: { email: true } },
};

function record(row: {
  id: string;
  name: string;
  kind: Input["kind"];
  hiredOn: Date | null;
  leftOn: Date | null;
  isActive: boolean;
  payrollReady: boolean;
  user: { email: string } | null;
}) {
  const { id, name, kind, isActive, payrollReady, user } = row;
  return {
    id,
    name,
    kind,
    isActive,
    payrollReady,
    hiredOn: fromDbDateOrNull(row.hiredOn),
    leftOn: fromDbDateOrNull(row.leftOn),
    email: user?.email ?? null,
  };
}

export type DirectoryEmployee = ReturnType<typeof record>;

export async function listDirectoryEmployees(db: Db, missingOnly = false) {
  const rows = await db.employee.findMany({
    where: missingOnly ? { payrollReady: false } : {},
    orderBy: [{ isActive: "desc" }, { createdAt: "asc" }, { id: "asc" }],
    select,
  });
  return rows.map(record);
}

export async function beforeEmployeeSave(
  declarations: readonly Feature[],
  tx: Tx,
  change: Parameters<NonNullable<Feature["beforeEmployeeSave"]>>[1],
) {
  for (const feature of declarations) await feature.beforeEmployeeSave?.(tx, change);
}

export async function lockEmployeeDirectory(tx: Tx) {
  await lockSettings(tx, "company");
  await lockSettings(tx, "payroll");
  await lockSettings(tx, "users");
}

async function lockDirectory(tx: Tx, options: Options, csv = false) {
  await lockEmployeeDirectory(tx);
  const company = await tx.company.findFirst({ select: featureColumns });
  const { payroll, attendance, paidLeave, payables, expenseRequests } = enabledFeatures(company);
  if (!company || (payroll ? !csv : !(attendance || paidLeave || payables || expenseRequests)))
    throw new SettingsError("従業員の登録先を確認してください");
  const user = await tx.user.findUnique({ where: { email: normalizeUserEmail(options.actor) } });
  if (
    !user?.isActive ||
    (payroll && !canHandlePayroll(user)) ||
    user.role !== options.role ||
    !["owner", "accountant"].includes(user.role)
  )
    throw new SettingsError("従業員の登録権限を確認してください");
}

const linked = "このメールはすでに従業員に紐づいています";

async function save(
  tx: Tx,
  input: Input,
  options: Options | { actor: string; role: "integration" },
  existingId?: string,
) {
  const id = existingId ?? newId();
  const { email, ...fields } = input;
  if (email && options.role === "accountant")
    throw new SettingsError("メールの登録は管理者だけができます");
  if (existingId) await tx.$queryRaw`SELECT id FROM employee WHERE id = ${id} FOR UPDATE`;
  const current = existingId
    ? await tx.employee.findUnique({
        where: { id },
        select: { ...select, birthDate: true, employmentInsured: true, payType: true },
      })
    : null;
  if (existingId && !current) throw new SettingsError("従業員が見つかりません");
  const before = current && record(current);
  if (email && before?.email) throw new SettingsError("設定の利用者で紐づけを確認してください");
  if (
    before &&
    !email &&
    before.name === fields.name &&
    before.kind === fields.kind &&
    before.hiredOn === fields.hiredOn &&
    before.leftOn === fields.leftOn
  )
    return id;
  if (
    fields.kind === "officer" &&
    current &&
    (current.employmentInsured || current.payType !== "monthly")
  )
    throw new SettingsError(
      "雇用保険か時給・日給の登録がある人です。給与を使う設定に戻し、給与の従業員で変更してください",
      { field: "kind" },
    );
  if (before) await assertEmployeeLeave(tx, before, fields);
  await beforeEmployeeSave(features, tx, {
    before,
    after: { id, ...fields },
    actor: options.actor,
  });
  if (current?.birthDate && fields.hiredOn <= fromDbDate(current.birthDate))
    throw new SettingsError("入社日・就任日は生年月日より後にしてください", { field: "hiredOn" });
  const data = {
    ...fields,
    hiredOn: toDbDate(fields.hiredOn),
    leftOn: fields.leftOn && toDbDate(fields.leftOn),
  };
  const row = current
    ? await tx.employee.update({ where: { id }, data, select })
    : await tx.employee.create({
        data: {
          id,
          ...data,
          payrollReady: false,
          basePay: 0n,
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
        },
        select,
      });
  if (email) {
    const user = await tx.user.findUnique({ where: { email } });
    if (user?.employeeId) throw new SettingsError(linked, { field: "email" });
    if (user && options.role === "integration")
      throw new SettingsError("このメールはすでに登録されています", { field: "email" });
    if (user) await updateUser(tx, { id: user.id, employeeId: id }, options);
    else await createUser(tx, { email, role: "employee", employeeId: id }, options);
  }
  await appendAuditLog(tx, {
    actor: options.actor,
    action: current ? "employee.update" : "employee.create",
    entity: "employee",
    entityId: id,
    before,
    after: { ...record(row), email: email ?? row.user?.email ?? null },
  });
  return id;
}

export async function saveIntegrationEmployee(
  tx: Tx,
  id: string | undefined,
  values: Record<string, unknown>,
  actor: string,
) {
  const current = id && (await tx.employee.findUniqueOrThrow({ where: { id }, select }));
  const before = current ? record(current) : undefined;
  const input = employeeInput.parse({
    name: before?.name,
    kind: before?.kind,
    hiredOn: before?.hiredOn,
    leftOn: before?.leftOn,
    ...values,
  });
  // A nightly sync sends the same email again: only another one is a change of the login.
  const email = input.email === before?.email ? null : input.email;
  return save(tx, { ...input, email }, { actor, role: "integration" }, id);
}

export async function saveDirectoryEmployee(
  db: Db,
  id: string | null,
  values: unknown,
  options: Options,
) {
  const input = employeeInput.parse(values);
  return runInTransaction(db, async (tx) => {
    await lockDirectory(tx, options);
    return save(tx, input, options, id === null ? undefined : idField("従業員").parse(id));
  });
}

export function parseEmployeeCsv(bytes: Uint8Array, allowEmail: boolean) {
  if (!bytes.length || bytes.length > 1_000_000)
    throw new SettingsError("CSV は 1 MB 以内にしてください");
  let table: string[][];
  try {
    table = parseCsvTable(decodeCsvBytes(bytes).text, ",", { rejectUnclosedQuote: true });
  } catch {
    throw new SettingsError("文字コードと引用符を確認してください");
  }
  const [header, ...records] = table;
  if (!allowEmail && header?.includes("メール"))
    throw new SettingsError("メールの列を外してください");
  if (
    !header ||
    !header.includes("名前") ||
    !header.includes("入社日") ||
    new Set(header).size !== header.length ||
    header.some((key) => !["名前", "区分", "入社日", "メール"].includes(key))
  )
    throw new SettingsError("名前・区分・入社日・メールの列を確認してください");
  const rows = records
    .map((cells, index) => ({ cells, line: index + 2 }))
    .filter(({ cells }) => !isBlankRow(cells));
  if (!rows.length || rows.length > 200)
    throw new SettingsError("登録件数は 1〜200 人にしてください");
  const emails = new Set<string>();
  return rows.map(({ cells, line }) => {
    const field = (key: string) => cells[header.indexOf(key)]?.trim() ?? "";
    const label = field("区分") || "従業員";
    const kind = label === "従業員" ? "employee" : label === "役員" ? "officer" : null;
    const hiredOn = field("入社日").replace(
      /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/,
      (_, year: string, month: string, day: string) =>
        `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
    );
    const values = {
      name: field("名前"),
      kind,
      hiredOn,
      email: normalizeUserEmail(field("メール")),
    };
    const parsed = employeeInput.safeParse(values);
    const errors = parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
    if (cells.length !== header.length) errors.push("列の数を確認してください");
    if (values.email && emails.has(values.email)) errors.push("メールが重複しています");
    emails.add(values.email);
    return { line, ...values, errors };
  });
}

export async function previewEmployeeCsv(db: Db, bytes: Uint8Array, options: Options) {
  const rows = parseEmployeeCsv(bytes, options.role === "owner");
  const today = toDbDate(todayInJapan());
  const [employees, users] = await Promise.all([
    db.employee.findMany({
      where: { isActive: true, OR: [{ leftOn: null }, { leftOn: { gte: today } }] },
      select: { name: true },
    }),
    db.user.findMany({
      where: {
        email: { in: rows.map((row) => row.email).filter(Boolean) },
        employeeId: { not: null },
      },
      select: { email: true },
    }),
  ]);
  const key = (name: string) => name.normalize("NFKC").trim();
  const names = new Set(employees.map((row) => key(row.name)));
  const used = new Set(users.map((row) => row.email));
  const seen = new Set<string>();
  const preview = rows.map((row) => {
    if (used.has(row.email)) row.errors.push(linked);
    const duplicate = names.has(key(row.name));
    const repeated = seen.has(key(row.name));
    seen.add(key(row.name));
    return { ...row, duplicate, repeated };
  });
  return {
    rows: preview,
    version: createHash("sha256").update(JSON.stringify(preview)).digest("hex"),
  };
}

export async function importEmployeeCsv(
  db: Db,
  bytes: Uint8Array,
  version: string,
  lines: number[],
  options: Options,
) {
  return runInTransaction(db, async (tx) => {
    await lockDirectory(tx, options, true);
    const preview = await previewEmployeeCsv(tx, bytes, options);
    if (preview.rows.some((row) => row.errors.length))
      throw new SettingsError("CSV の誤りを確認してください");
    if (preview.version !== version)
      throw new SettingsError("登録状況が変わりました。CSV を選び直してください");
    const selected = preview.rows.filter((row) => lines.includes(row.line));
    if (!selected.length || selected.length !== lines.length)
      throw new SettingsError("登録する従業員を選んでください");
    for (const { name, kind, hiredOn, email } of selected)
      await save(tx, employeeInput.parse({ name, kind, hiredOn, email }), options);
    return selected.length;
  });
}
