import { createDeal, updateDeal, changeDealStage, lockExternalId, type Tx } from "@niho-finance/db";
import { z } from "zod";
import { defineOperation, type OperationContext } from "../operation";
import { externalIdField, pageOutput } from "../fields";
import { createNumbered } from "./books";
import {
  id,
  expected,
  number,
  paging,
  customerRef,
  customerId,
  assigneeId,
  dealInput,
  dealOutput,
  stageInput,
  read,
  write,
  get,
  list,
  lockChild,
  numberedId,
  setNumber,
  invalid,
  currentCustomer,
} from "./customer-fields";

const path = "/customers/deals";
const createInput = dealInput.extend({ ...customerRef, stageId: id.optional() });
const dealList = defineOperation({
  ...read,
  name: "customers.deals.list",
  summary: "案件の一覧",
  path,
  input: z.strictObject({
    ...paging,
    ...customerRef,
    externalId: externalIdField.optional(),
    status: z.enum(["open", "hold", "won", "lost", "all"]).default("all"),
  }),
  output: pageOutput(dealOutput),
  run: async (db, input, context) =>
    list(db, "deal", input, context, {
      id: await numberedId(db, "deal", input.externalId, context),
      customerId: await customerId(db, input, context),
      ...(input.status !== "all" && { stage: { kind: input.status } }),
    }),
});
const dealGet = defineOperation({
  ...read,
  name: "customers.deals.get",
  summary: "案件 1 件",
  path: path + "/{id}",
  input: z.strictObject({ id }),
  output: dealOutput,
  run: (db, { id }, context) => get(db, "deal", id, context),
});
async function create(
  tx: Tx,
  input: z.output<typeof createInput>,
  externalId: string | undefined,
  context: OperationContext,
) {
  const customer = (await customerId(tx, input, context, true))!;
  const row = await createNumbered(tx, context, "deal", externalId, async () =>
    createDeal(tx, customer, { ...input, assigneeId: await assigneeId(tx, input) }, context),
  );
  return get(tx, "deal", row.id, context);
}
const dealCreate = defineOperation({
  ...write("deal", "POST", 201),
  name: "customers.deals.create",
  summary: "案件の登録",
  path,
  input: createInput.extend(number),
  output: dealOutput,
  run: (tx, { externalId, ...input }, context) =>
    create(tx, input, externalId ?? undefined, context),
});
async function update(
  tx: Tx,
  id: string,
  input: Partial<z.output<typeof createInput>> & { expectedRevision?: number | undefined },
  context: OperationContext,
) {
  await lockChild(tx, "deal", id);
  const before = await get(tx, "deal", id, context);
  const customer = await customerId(tx, input, context, !!input.customerExternalId);
  if (customer && customer !== before.customerId) invalid("案件の顧客を確認してください");
  if (input.stageId && input.stageId !== before.stage.id)
    invalid("フェーズの変更には stage を使ってください");
  await updateDeal(
    tx,
    {
      ...before,
      ...input,
      expectedRevision: input.expectedRevision ?? before.revision,
      assigneeId: await assigneeId(tx, input, before.assignee?.id ?? null),
    },
    context,
  );
}
const dealUpdate = defineOperation({
  ...write("deal", "PATCH"),
  name: "customers.deals.update",
  summary: "案件の変更",
  path: path + "/{id}",
  input: dealInput.partial().extend({ id, ...expected, ...number }),
  output: dealOutput,
  run: async (tx, { id, externalId, ...input }, context) => {
    await update(tx, id, input, context);
    await setNumber(tx, "deal", id, externalId, context);
    return get(tx, "deal", id, context);
  },
});
const put = defineOperation({
  ...write("deal", "PUT"),
  name: "customers.deals.put_external",
  summary: "先方の番号で案件を登録か変更",
  path: path + "/external/{externalId}",
  input: createInput.partial().extend({ externalId: externalIdField, ...expected }),
  output: dealOutput,
  run: async (tx, { externalId, ...input }, context) => {
    const found = await lockExternalId(
      tx,
      { integrationId: context.integrationId, entity: "deal" },
      externalId,
    );
    if (!found) return create(tx, createInput.parse(input), externalId, context);
    const deal = await tx.deal.findUnique({ where: { id: found }, select: { customerId: true } });
    if (deal) await currentCustomer(tx, deal.customerId, true);
    await update(tx, found, input, context);
    return get(tx, "deal", found, context);
  },
});
const stage = defineOperation({
  ...write("deal"),
  name: "customers.deals.stage",
  summary: "案件のフェーズを変更する",
  path: path + "/{id}/stage",
  input: stageInput.extend({ id, ...expected }),
  output: dealOutput,
  run: async (tx, input, context) => {
    await lockChild(tx, "deal", input.id);
    const before = await get(tx, "deal", input.id, context);
    const fields =
      before.stage.id === input.stageId
        ? { lossNote: before.lossNote, lossReason: before.lossReason, closedOn: before.closedOn }
        : {};
    await changeDealStage(
      tx,
      { ...fields, ...input, expectedRevision: input.expectedRevision ?? before.revision },
      context,
    );
    return get(tx, "deal", input.id, context);
  },
});
export const deals = [dealList, dealGet, dealCreate, dealUpdate, put, stage] as const;
