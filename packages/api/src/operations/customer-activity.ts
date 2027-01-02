import {
  saveCustomerRecord,
  updateCustomerRecord,
  deleteCustomerRecord,
  customerHandlerId,
  createCustomerTask,
  updateCustomerTask,
  completeCustomerTask,
  reopenCustomerTask,
  deleteCustomerTask,
  lockCustomer,
  active,
  type Tx,
} from "@niho-finance/db";
import { z } from "zod";
import { defineOperation, type OperationContext } from "../operation";
import { pageOutput, dates, dateRange } from "../fields";
import { createNumbered } from "./books";
import {
  id,
  byId,
  expected,
  number,
  paging,
  customerRef,
  dealRef,
  customerId,
  dealId,
  assigneeId,
  recordInput,
  taskInput,
  recordOutput,
  taskOutput,
  read,
  write,
  get,
  list,
  lockChild,
  one,
  missing,
} from "./customer-fields";

const recordPath = "/customers/records";
const taskPath = "/customers/tasks";
const filters = { ...paging, ...customerRef, ...dealRef, ...dates };
const references = { ...customerRef, ...dealRef };
const link = { ...dealRef, contactId: id.nullable().optional() };
const recordList = defineOperation({
  ...read,
  name: "customers.records.list",
  summary: "対応の記録の一覧",
  path: recordPath,
  input: z.strictObject(filters),
  output: pageOutput(recordOutput),
  run: async (db, input, context) => {
    const { gte, lte } = dateRange(input);
    const offset = 9 * 3600000;
    return list(db, "customer_record", input, context, {
      customerId: await customerId(db, input, context),
      ...(one(input.dealId, input.dealExternalId) && { dealId: await dealId(db, input, context) }),
      occurredAt: {
        gte: gte && new Date(gte.getTime() - offset),
        lt: lte && new Date(lte.getTime() + 86400000 - offset),
      },
    });
  },
});
const recordGet = defineOperation({
  ...read,
  name: "customers.records.get",
  summary: "対応の記録 1 件",
  path: recordPath + "/{id}",
  input: z.strictObject({ id }),
  output: recordOutput,
  run: (db, { id }, context) => get(db, "customer_record", id, context),
});
const recordCreate = defineOperation({
  ...write("customer_record", "POST", 201),
  name: "customers.records.create",
  summary: "対応の記録の登録",
  path: recordPath,
  input: recordInput.extend({
    ...references,
    ...link,
    recordedById: id.optional(),
    recordedByEmail: z.email().optional(),
  }),
  output: recordOutput,
  run: async (tx, input, context) => {
    const customer = await customerId(tx, input, context, true);
    one(input.recordedById, input.recordedByEmail);
    const recordedById = input.recordedByEmail
      ? await customerHandlerId(tx, input.recordedByEmail)
      : input.recordedById;
    const row = await createNumbered(
      tx,
      context,
      "customer_record",
      input.externalId ?? undefined,
      async () =>
        saveCustomerRecord(
          tx,
          {
            ...input,
            customerId: customer,
            dealId: await dealId(tx, input, context),
            recordedById,
            occurredAt: input.occurredAt ? new Date(input.occurredAt) : undefined,
          },
          context,
        ),
    );
    return get(tx, "customer_record", row.id, context);
  },
});
const recordUpdate = defineOperation({
  ...write("customer_record", "PATCH"),
  name: "customers.records.update",
  summary: "対応の記録の変更",
  path: recordPath + "/{id}",
  input: recordInput
    .omit({ externalId: true })
    .partial()
    .extend({ id, ...expected, ...link }),
  output: recordOutput,
  run: async (tx, input, context) => {
    await lockChild(tx, "customer_record", input.id);
    const before = await get(tx, "customer_record", input.id, context);
    await updateCustomerRecord(
      tx,
      {
        ...before,
        ...input,
        expectedRevision: input.expectedRevision ?? before.revision,
        dealId: await dealId(tx, input, context, before.dealId),
        occurredAt: new Date(input.occurredAt ?? before.occurredAt),
      },
      context,
    );
    return get(tx, "customer_record", input.id, context);
  },
});
const recordDelete = defineOperation({
  ...write("customer_record"),
  name: "customers.records.delete",
  summary: "対応の記録の削除",
  path: recordPath + "/{id}/delete",
  input: byId,
  output: z.object({ id }),
  run: async (tx, input, context) => {
    await lockChild(tx, "customer_record", input.id);
    const before = await get(tx, "customer_record", input.id, context);
    return deleteCustomerRecord(
      tx,
      { id: input.id, expectedRevision: input.expectedRevision ?? before.revision },
      context,
    );
  },
});
export const records = [recordList, recordGet, recordCreate, recordUpdate, recordDelete] as const;

const taskList = defineOperation({
  ...read,
  name: "customers.tasks.list",
  summary: "次の予定の一覧",
  path: taskPath,
  input: z.strictObject({
    ...filters,
    assigneeId: id.optional(),
    status: z.enum(["open", "done", "all"]).default("open"),
  }),
  output: pageOutput(taskOutput),
  run: async (db, input, context) =>
    list(db, "customer_task", input, context, {
      customerId: await customerId(db, input, context),
      ...(one(input.dealId, input.dealExternalId) && { dealId: await dealId(db, input, context) }),
      assigneeId: input.assigneeId,
      dueOn: dateRange(input),
      ...(input.status !== "all" && { doneAt: input.status === "open" ? null : { not: null } }),
    }),
});
const taskGet = defineOperation({
  ...read,
  name: "customers.tasks.get",
  summary: "次の予定 1 件",
  path: taskPath + "/{id}",
  input: z.strictObject({ id }),
  output: taskOutput,
  run: (db, { id }, context) => get(db, "customer_task", id, context),
});
const taskCreate = defineOperation({
  ...write("customer_task", "POST", 201),
  name: "customers.tasks.create",
  summary: "次の予定の登録",
  path: taskPath,
  input: taskInput.extend({ ...references, ...number }),
  output: taskOutput,
  run: async (tx, input, context) => {
    const customerIdValue = (await customerId(tx, input, context, true))!;
    const customer = await lockCustomer(tx, customerIdValue);
    const deal = await dealId(tx, input, context);
    const linked = deal
      ? ((await tx.deal.findFirst({ where: { id: deal, customerId: customer.id, ...active } })) ??
        missing())
      : null;
    const assignee = await assigneeId(tx, input, linked?.assigneeId ?? customer.assigneeId);
    const row = await createNumbered(
      tx,
      context,
      "customer_task",
      input.externalId ?? undefined,
      () =>
        createCustomerTask(
          tx,
          customer.id,
          {
            ...input,
            dealId: deal,
            assigneeId: assignee,
          },
          context,
        ),
    );
    return get(tx, "customer_task", row.id, context);
  },
});
const taskUpdate = defineOperation({
  ...write("customer_task", "PATCH"),
  name: "customers.tasks.update",
  summary: "次の予定の変更",
  path: taskPath + "/{id}",
  input: taskInput.partial().extend({ id, ...expected, ...dealRef }),
  output: taskOutput,
  run: async (tx, input, context) => {
    await lockChild(tx, "customer_task", input.id);
    const before = await get(tx, "customer_task", input.id, context);
    await updateCustomerTask(
      tx,
      {
        ...before,
        ...input,
        expectedRevision: input.expectedRevision ?? before.revision,
        dealId: await dealId(tx, input, context, before.dealId),
        assigneeId: await assigneeId(tx, input, before.assignee.id),
      },
      context,
    );
    return get(tx, "customer_task", input.id, context);
  },
});
async function changeTask(
  tx: Tx,
  input: z.output<typeof byId>,
  context: OperationContext,
  change: typeof completeCustomerTask,
) {
  await lockChild(tx, "customer_task", input.id);
  const before = await get(tx, "customer_task", input.id, context);
  return change(
    tx,
    { id: input.id, expectedRevision: input.expectedRevision ?? before.revision },
    context,
  );
}
const complete = defineOperation({
  ...write("customer_task"),
  name: "customers.tasks.complete",
  summary: "予定を完了する",
  path: taskPath + "/{id}/complete",
  input: byId,
  output: taskOutput,
  run: async (tx, input, context) => {
    await changeTask(tx, input, context, completeCustomerTask);
    return get(tx, "customer_task", input.id, context);
  },
});
const reopen = defineOperation({
  ...write("customer_task"),
  name: "customers.tasks.reopen",
  summary: "予定を再開する",
  path: taskPath + "/{id}/reopen",
  input: byId,
  output: taskOutput,
  run: async (tx, input, context) => {
    await changeTask(tx, input, context, reopenCustomerTask);
    return get(tx, "customer_task", input.id, context);
  },
});
const remove = defineOperation({
  ...write("customer_task"),
  name: "customers.tasks.delete",
  summary: "予定を削除する",
  path: taskPath + "/{id}/delete",
  input: byId,
  output: z.object({ id }),
  run: (tx, input, context) => changeTask(tx, input, context, deleteCustomerTask),
});
export const tasks = [taskList, taskGet, taskCreate, taskUpdate, complete, reopen, remove] as const;
