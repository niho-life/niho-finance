import {
  employeeSelect,
  EMAIL_PATTERN,
  findByExternalId,
  fromDbDateOrNull,
  listExternalIds,
  lockEmployeeDirectory,
  recordsAttendance,
  saveIntegrationEmployee,
  setExternalId,
  todayInJapan,
  toDbDate,
  type Db,
  type Tx,
} from "@niho-finance/db";
import { z } from "zod";
import { externalIdField, pageInput, pageOutput, updated } from "../fields";
import { defineOperation, type OperationContext, type OperationGroup } from "../operation";
import { employeesResource } from "../resources";
import { createNumbered, missing } from "./books";

const entity = "employee";
const kindOf = ({ integrationId }: OperationContext) => ({ integrationId, entity });
const id = z.string();
const fields = {
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["employee", "officer"]),
  hiredOn: z.iso.date(),
  leftOn: z.iso.date().nullable().optional(),
  email: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .regex(EMAIL_PATTERN)
    .optional()
    .describe("新しい従業員のログインを作るメール"),
};
const changes = {
  ...fields,
  name: fields.name.optional(),
  kind: fields.kind.optional(),
  hiredOn: fields.hiredOn.optional(),
};
const listItem = z.object({
  id,
  name: z.string(),
  kind: fields.kind,
  hiredOn: z.iso.date().nullable(),
  leftOn: z.iso.date().nullable(),
  status: z.enum(["active", "inactive"]),
  recordsAttendance: z.boolean(),
  externalId: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  email: z.string().nullable().optional().describe("employees:read がある場合のみ"),
});
const output = listItem.meta({ id: "Employee" });

const select = {
  ...employeeSelect,
  updatedAt: true,
  user: { select: { email: true, updatedAt: true } },
} as const;
type Row = Awaited<ReturnType<typeof rowsOf>>[number];
function rowsOf(db: Db, ids: string[]) {
  return db.employee.findMany({ where: { id: { in: ids } }, select, orderBy: { id: "asc" } });
}
async function readRows(db: Db, rows: Row[], context: OperationContext) {
  const numbers = await listExternalIds(
    db,
    kindOf(context),
    rows.map((row) => row.id),
  );
  const today = toDbDate(todayInJapan(context.now));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    status:
      row.isActive && (!row.leftOn || row.leftOn >= today)
        ? ("active" as const)
        : ("inactive" as const),
    hiredOn: fromDbDateOrNull(row.hiredOn),
    leftOn: fromDbDateOrNull(row.leftOn),
    recordsAttendance: recordsAttendance(row),
    externalId: numbers.get(row.id) ?? null,
    updatedAt: (row.user && row.user.updatedAt > row.updatedAt
      ? row.user.updatedAt
      : row.updatedAt
    ).toISOString(),
    ...(context.scopes.includes("employees:read") && { email: row.user?.email ?? null }),
  }));
}
async function readOne(db: Db, id: string, context: OperationContext) {
  const [row] = await readRows(db, await rowsOf(db, [id]), context);
  return row ?? missing();
}
const read = {
  method: "GET",
  access: "accountant",
  feature: null,
  scope: "employees:read",
} as const;
const list = defineOperation({
  ...read,
  name: "attendance.employees",
  summary: "従業員の一覧",
  path: "/employees",
  scope: ["attendance:read", "employees:read"],
  feature: "attendance",
  input: z.strictObject({
    ...pageInput,
    ...updated,
    status: z.enum(["active", "inactive"]).optional(),
    externalId: externalIdField.optional(),
  }),
  output: pageOutput(listItem),
  async run(db, input, context) {
    const today = toDbDate(todayInJapan(context.now));
    const active = { isActive: true, OR: [{ leftOn: null }, { leftOn: { gte: today } }] };
    const numbered =
      input.externalId === undefined
        ? undefined
        : ((await findByExternalId(db, kindOf(context), input.externalId)) ?? "");
    const since = input.updatedFrom && new Date(input.updatedFrom);
    const rows = await db.employee.findMany({
      where: {
        ...(input.status && (input.status === "active" ? active : { NOT: active })),
        ...(numbered !== undefined && { id: numbered }),
        ...(input.after !== undefined && {
          id: { gt: input.after, ...(numbered !== undefined && { equals: numbered }) },
        }),
        ...(since && {
          AND: [{ OR: [{ updatedAt: { gte: since } }, { user: { updatedAt: { gte: since } } }] }],
        }),
      },
      select,
      orderBy: { id: "asc" },
      take: input.limit + 1,
    });
    const items = await readRows(db, rows.slice(0, input.limit), context);
    return { items, next: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null };
  },
});
const get = defineOperation({
  ...read,
  name: "employees.get",
  summary: "従業員 1 件",
  path: "/employees/{id}",
  input: z.strictObject({ id }),
  output,
  run: (db, { id }, context) => readOne(db, id, context),
});

const write = {
  scope: "employees:write",
  access: "owner",
  feature: null,
  entity,
  output,
  visibleOutput(body: unknown, scopes: readonly string[]) {
    if (
      scopes.includes("employees:read") ||
      !body ||
      typeof body !== "object" ||
      !("email" in body)
    )
      return body;
    const copy = { ...body };
    delete copy.email;
    return copy;
  },
} as const;
type Changes = z.output<z.ZodObject<typeof changes>>;
async function createEmployee(
  tx: Tx,
  values: Changes,
  externalId: string | undefined,
  context: OperationContext,
) {
  const { id } = await createNumbered(tx, context, entity, externalId, async () => ({
    id: await saveIntegrationEmployee(tx, undefined, values, context.actor),
  }));
  return readOne(tx, id, context);
}
async function updateEmployee(
  tx: Tx,
  id: string,
  values: Changes,
  externalId: string | null | undefined,
  context: OperationContext,
) {
  const before = await readOne(tx, id, context);
  await saveIntegrationEmployee(tx, id, values, context.actor);
  if (externalId !== undefined && before.externalId !== externalId) {
    await setExternalId(tx, kindOf(context), id, externalId, context);
    await tx.employee.update({ where: { id }, data: { updatedAt: new Date() } });
  }
  return readOne(tx, id, context);
}
const create = defineOperation({
  ...write,
  name: "employees.create",
  summary: "従業員の登録",
  method: "POST",
  path: "/employees",
  status: 201,
  input: z.strictObject({ ...fields, externalId: externalIdField.nullable().optional() }),
  async run(tx, { externalId, ...values }, context) {
    await lockEmployeeDirectory(tx);
    return createEmployee(tx, values, externalId ?? undefined, context);
  },
});
const update = defineOperation({
  ...write,
  name: "employees.update",
  summary: "従業員の変更（退職日の取り消しは null）",
  method: "PATCH",
  path: "/employees/{id}",
  status: 200,
  input: z.strictObject({ id, ...changes, externalId: externalIdField.nullable().optional() }),
  async run(tx, { id, externalId, ...values }, context) {
    await lockEmployeeDirectory(tx);
    return updateEmployee(tx, id, values, externalId, context);
  },
});
const put = defineOperation({
  ...write,
  name: "employees.put_external",
  summary: "先方の番号で従業員を登録か変更（登録には名前・区分・入社日が必要）",
  method: "PUT",
  path: "/employees/external/{externalId}",
  status: 200,
  input: z.strictObject({ ...changes, externalId: externalIdField }),
  async run(tx, { externalId, ...values }, context) {
    await lockEmployeeDirectory(tx);
    const found = await findByExternalId(tx, kindOf(context), externalId);
    return found
      ? updateEmployee(tx, found, values, undefined, context)
      : createEmployee(tx, values, externalId, context);
  },
});
export const employeeOperations = {
  resource: employeesResource.resource,
  label: employeesResource.label,
  contents: employeesResource.contents,
  operations: [list, get, create, update, put],
} as const satisfies OperationGroup;
