import {
  createCustomer,
  updateCustomer,
  createCustomerContact,
  updateCustomerContact,
  deleteCustomerContact,
  customerIntake,
  lockCustomer,
  lockExternalId,
  listDealStages,
  active,
  type Tx,
} from "@niho-finance/db";
import { z } from "zod";
import { customersResource } from "../resources";
import { defineOperation, type OperationContext, type OperationGroup } from "../operation";
import { externalIdField, pageOutput } from "../fields";
import { createNumbered } from "./books";
import {
  id,
  customerOutput,
  customerFields,
  customerInput,
  contact,
  contactOutput,
  contactSelect,
  customerId,
  currentCustomer,
  assigneeId,
  byId,
  expected,
  number,
  paging,
  read,
  write,
  missing,
  get,
  list,
  setNumber,
  numberedId,
  stageOutput,
  recordInput,
  taskInput,
} from "./customer-fields";
import { records, tasks } from "./customer-activity";
import { deals } from "./customer-deals";

const path = "/customers";
const customerList = defineOperation({
  ...read,
  name: "customers.list",
  summary: "顧客の一覧",
  path,
  input: z.strictObject({ ...paging, externalId: externalIdField.optional() }),
  output: pageOutput(customerOutput),
  run: async (db, input, context) =>
    list(db, "customer", input, context, {
      id: await numberedId(db, "customer", input.externalId, context),
    }),
});
const customerGet = defineOperation({
  ...read,
  name: "customers.get",
  summary: "顧客 1 件",
  path: path + "/{id}",
  input: z.strictObject({ id }),
  output: customerOutput,
  run: async (db, { id }, context) =>
    get(db, "customer", (await currentCustomer(db, id)).id, context),
});

async function create(
  tx: Tx,
  input: z.output<typeof customerInput>,
  externalId: string | undefined,
  context: OperationContext,
) {
  const { id } = await createNumbered(tx, context, "customer", externalId, async () =>
    createCustomer(tx, { ...input, assigneeId: await assigneeId(tx, input) }, context),
  );
  return id;
}
const customerCreate = defineOperation({
  ...write("customer", "POST", 201),
  name: "customers.create",
  summary: "顧客の登録",
  path,
  input: customerInput.extend({ ...number, contacts: z.array(contact).optional() }),
  output: customerOutput,
  run: async (tx, { externalId, contacts, ...input }, context) => {
    const id = await create(tx, input, externalId ?? undefined, context);
    for (const person of contacts ?? []) await createCustomerContact(tx, id, person, context);
    return get(tx, "customer", id, context);
  },
});
async function update(
  tx: Tx,
  id: string,
  input: Partial<z.output<typeof customerInput>> & { expectedRevision?: number | undefined },
  context: OperationContext,
) {
  const before = await lockCustomer(tx, id);
  await updateCustomer(
    tx,
    {
      ...before,
      ...input,
      assigneeId: await assigneeId(tx, input, before.assigneeId),
      expectedRevision: input.expectedRevision ?? before.revision,
    },
    context,
  );
}
const customerUpdate = defineOperation({
  ...write("customer", "PATCH"),
  name: "customers.update",
  summary: "顧客の変更",
  path: path + "/{id}",
  input: customerInput.partial().extend({ id, ...expected, ...number }),
  output: customerOutput,
  run: async (tx, { id, externalId, ...input }, context) => {
    const target = (await currentCustomer(tx, id)).id;
    await update(tx, target, input, context);
    await setNumber(tx, "customer", target, externalId, context);
    return get(tx, "customer", target, context);
  },
});
const put = defineOperation({
  ...write("customer", "PUT"),
  name: "customers.put_external",
  summary: "先方の番号で顧客を登録か変更",
  path: path + "/external/{externalId}",
  input: customerInput.partial().extend({ externalId: externalIdField, ...expected }),
  output: customerOutput,
  run: async (tx, { externalId, ...input }, context) => {
    const found = await lockExternalId(
      tx,
      { integrationId: context.integrationId, entity: "customer" },
      externalId,
    );
    if (!found)
      return get(
        tx,
        "customer",
        await create(tx, customerInput.parse(input), externalId, context),
        context,
      );
    const { id } = await currentCustomer(tx, found, true);
    await update(tx, id, input, context);
    return get(tx, "customer", id, context);
  },
});

const intake = defineOperation({
  ...write("customer"),
  name: "customers.intake",
  summary: "問い合わせの受付",
  path: path + "/intake",
  input: customerFields.extend({
    contact: contact.optional(),
    record: recordInput,
    task: taskInput.optional(),
  }),
  output: z
    .object({
      id,
      created: z.boolean(),
      contactId: id.nullable(),
      recordId: id,
      taskId: id.nullable(),
    })
    .meta({ id: "CustomerIntake" }),
  run: async (tx, { contact, record, task, ...customer }, context) => {
    const { externalId, ...details } = record;
    const receive = async () =>
      customerIntake(
        tx,
        {
          customer: { ...customer, assigneeId: await assigneeId(tx, customer) },
          contact,
          record: {
            ...details,
            occurredAt: details.occurredAt ? new Date(details.occurredAt) : undefined,
          },
          ...(task && {
            task: {
              ...task,
              ...(task.assigneeId !== undefined || task.assigneeEmail !== undefined
                ? { assigneeId: await assigneeId(tx, task) }
                : {}),
            },
          }),
        },
        context,
      );
    if (!externalId) return receive();
    const { result } = await createNumbered(
      tx,
      context,
      "customer_record",
      externalId,
      async () => {
        const result = await receive();
        return { id: result.recordId, result };
      },
    );
    return result;
  },
});
const contacts = path + "/{customerId}/contacts";
const contactCreate = defineOperation({
  ...write("customer_contact", "POST", 201),
  name: "customers.contacts.create",
  summary: "連絡先の登録",
  path: contacts,
  input: contact.extend({ customerId: id }),
  output: contactOutput,
  run: async (tx, input, context) =>
    createCustomerContact(tx, (await customerId(tx, input, context, true))!, input, context),
});
const contactUpdate = defineOperation({
  ...write("customer_contact", "PATCH"),
  name: "customers.contacts.update",
  summary: "連絡先の変更",
  path: contacts + "/{id}",
  input: contact.partial().extend({ customerId: id, id, ...expected }),
  output: contactOutput,
  run: async (tx, input, context) => {
    const customer = (await customerId(tx, input, context, true))!;
    await lockCustomer(tx, customer);
    const before =
      (await tx.customerContact.findFirst({
        where: { id: input.id, customerId: customer, ...active },
        select: contactSelect,
      })) ?? missing();
    return updateCustomerContact(tx, customer, input.id, { ...before, ...input }, context);
  },
});
const contactDelete = defineOperation({
  ...write("customer_contact"),
  name: "customers.contacts.delete",
  summary: "連絡先の削除",
  path: contacts + "/{id}/delete",
  input: byId.extend({ customerId: id }),
  output: z.object({ id }),
  run: async (tx, input, context) => {
    const customer = (await customerId(tx, input, context, true))!;
    await lockCustomer(tx, customer);
    if (
      !(await tx.customerContact.count({
        where: { customerId: customer, id: input.id, ...active },
      }))
    )
      missing();
    return deleteCustomerContact(tx, customer, input.id, context, input.expectedRevision);
  },
});
const stages = defineOperation({
  ...read,
  name: "customers.stages.list",
  summary: "フェーズの一覧",
  path: path + "/stages",
  input: z.strictObject({}),
  output: z.object({ items: z.array(stageOutput) }),
  run: async (db) => ({ items: await listDealStages(db, true) }),
});
export const customerOperations = {
  ...customersResource,
  operations: [
    customerList,
    customerGet,
    customerCreate,
    customerUpdate,
    put,
    intake,
    contactCreate,
    contactUpdate,
    contactDelete,
    ...records,
    ...tasks,
    ...deals,
    stages,
  ],
} as const satisfies OperationGroup;
