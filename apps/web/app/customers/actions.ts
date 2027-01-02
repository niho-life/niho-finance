"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dateParts, isCalendarDate, lastDayOfMonth } from "@niho-finance/ledger";
import {
  SettingsError,
  mergeCustomers,
  undoCustomerMerge,
  markCustomersDistinct,
  previewCustomerErase,
  eraseCustomer,
  setCustomerMail,
  type MergeInput,
  listCustomerHistory,
  listDealCustomers,
  createCustomer,
  findDuplicateCustomers,
  updateCustomer,
  deleteCustomer,
  restoreCustomer,
  createCustomerContact,
  updateCustomerContact,
  deleteCustomerContact,
  saveCustomerRecord,
  updateCustomerRecord,
  deleteCustomerRecord,
  createCustomerTask,
  updateCustomerTask,
  deleteCustomerTask,
  completeCustomerTask,
  reopenCustomerTask,
  hasNextCustomerTask,
  createDeal,
  updateDeal,
  changeDealMonth,
  changeDealStage,
  deleteDeal,
  restoreDeal,
  createDealStage,
  renameDealStage,
  reorderDealStages,
  setDealStageActive,
  setDealStageInOutlook,
  runInTransaction,
  type Tx,
} from "@niho-finance/db";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { db, loadCompanyFeatures } from "@/lib/data";

async function write<T>(run: (tx: Tx, options: { actor: string }) => Promise<T>) {
  const result = await attempt(async () => {
    const user = await selfServiceIdentity();
    return runInTransaction(await db(), (tx) => run(tx, { actor: user.email }));
  });
  if (result.ok) revalidatePath("/customers", "layout");
  return result;
}
function revision(fields: { id?: string; expectedRevision?: string | number }) {
  return { id: parseId(fields.id), expectedRevision: Number(fields.expectedRevision) };
}
function resultFields(fields: Record<string, string>) {
  return {
    stageId: parseId(fields.stageId),
    closedOn: fields.closedOn,
    lossReason: fields.lossReason || null,
    lossNote: fields.lossNote,
  };
}
async function read<T>(run: () => Promise<T>) {
  return attempt(async () => {
    await selfServiceIdentity();
    if (!(await loadCompanyFeatures()).customers)
      throw new SettingsError("顧客・案件をオンにしてください");
    return run();
  });
}
export async function searchCustomersAction(search: string) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return read(async () => listDealCustomers(await db(), z.string().max(100).parse(search)));
}
export async function historyAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return read(async () => {
    const fields = formValues(form);
    const kind = z.enum(["all", "record", "change"]).parse(fields.kind);
    const cursor = { at: z.date().parse(new Date(fields.at!)), id: parseId(fields.id) };
    return listCustomerHistory(await db(), parseId(fields.customerId), {
      kind,
      dealId: fields.dealId ? parseId(fields.dealId) : undefined,
      cursor,
    });
  });
}
export async function saveCustomerAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    if (fields.id) {
      const row = await updateCustomer(tx, { ...fields, ...revision(fields) }, options);
      return { id: row.id, duplicates: [] };
    }
    if (fields.separate !== "yes") {
      const duplicates = await findDuplicateCustomers(tx, fields);
      if (duplicates.length) return { id: null, duplicates };
    }
    const firstRecord = fields.firstContent?.trim()
      ? { kind: fields.firstKind, content: fields.firstContent }
      : undefined;
    const row = await createCustomer(tx, { ...fields, firstRecord }, options);
    return { id: row.id, duplicates: [] };
  });
}
export async function deleteCustomerAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async (tx, options) => {
    await deleteCustomer(tx, revision(formValues(form)), options);
    return null;
  });
}
export async function restoreCustomerAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async (tx, options) => {
    await restoreCustomer(tx, revision(formValues(form)), options);
    return null;
  });
}
export async function contactAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    const customerId = parseId(fields.customerId);
    if (!fields.id) await createCustomerContact(tx, customerId, fields, options);
    else if (fields.remove === "yes")
      await deleteCustomerContact(tx, customerId, parseId(fields.id), options);
    else await updateCustomerContact(tx, customerId, parseId(fields.id), fields, options);
    return null;
  });
}
export async function recordAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    const occurredAt = fields.occurredAt
      ? new Date(fields.occurredAt + "+09:00")
      : fields.originalAt
        ? new Date(fields.originalAt)
        : undefined;
    const record = { ...fields, occurredAt };
    if (fields.id) {
      if (fields.remove === "yes") await deleteCustomerRecord(tx, revision(fields), options);
      else await updateCustomerRecord(tx, { ...record, ...revision(fields) }, options);
    } else {
      await saveCustomerRecord(
        tx,
        {
          ...record,
          customerId: parseId(fields.customerId),
          nextTask: fields.dueOn
            ? {
                dueOn: fields.dueOn,
                content: fields.nextContent?.trim() || "連絡",
                assigneeId: fields.assigneeId,
              }
            : undefined,
          stageChange: fields.stageId
            ? { ...resultFields(fields), expectedRevision: Number(fields.dealRevision) }
            : undefined,
          completeTask: fields.completeTask
            ? { id: parseId(fields.completeTask), expectedRevision: Number(fields.taskRevision) }
            : undefined,
        },
        options,
      );
    }
    return null;
  });
}
export async function taskAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    const task = { ...fields, content: fields.content?.trim() || "連絡" };
    if (!fields.id) await createCustomerTask(tx, parseId(fields.customerId), task, options);
    else if (fields.remove === "yes") await deleteCustomerTask(tx, revision(fields), options);
    else await updateCustomerTask(tx, { ...task, ...revision(fields) }, options);
    return null;
  });
}
export async function completeTaskAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const row = await completeCustomerTask(tx, revision(formValues(form)), options);
    const hasNext = await hasNextCustomerTask(tx, row.customerId, row.dealId);
    return { revision: row.revision, hasNext };
  });
}
export async function reopenTaskAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    await reopenCustomerTask(tx, revision(formValues(form)), options);
    return null;
  });
}
export async function dealAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    if (!fields.id) await createDeal(tx, parseId(fields.customerId), fields, options);
    else {
      const row = await updateDeal(tx, { ...fields, ...revision(fields) }, options);
      if (row.closedOn)
        await changeDealStage(
          tx,
          {
            id: row.id,
            expectedRevision: row.revision,
            ...resultFields({
              ...fields,
              stageId: row.stageId,
              lossReason: fields.lossReason ?? row.lossReason ?? "",
              lossNote: fields.lossNote ?? row.lossNote ?? "",
            }),
          },
          options,
        );
    }
    return null;
  });
}
export async function changeDealMonthAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    const month = fields.month;
    let expectedOn = null;
    if (month !== "") {
      const start = month + "-01";
      if (!isCalendarDate(start)) throw new SettingsError("月を選び直してください");
      const { year, month: number } = dateParts(start);
      expectedOn = lastDayOfMonth(year, number);
    }
    const row = await changeDealMonth(tx, { ...revision(fields), expectedOn }, options);
    return { revision: row.revision, expectedOn };
  });
}

export async function undoDealMonthAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    if (fields.expectedOn !== "" && !isCalendarDate(fields.expectedOn))
      throw new SettingsError("画面を読み込み直してください");
    await changeDealMonth(tx, { ...revision(fields), expectedOn: fields.expectedOn }, options);
    return null;
  });
}

export async function changeStageAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    await changeDealStage(tx, { ...revision(fields), ...resultFields(fields) }, options);
    return null;
  });
}
export async function deleteDealAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async (tx, options) => {
    await deleteDeal(tx, revision(formValues(form)), options);
    return null;
  });
}
export async function restoreDealAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async (tx, options) => {
    await restoreDeal(tx, revision(formValues(form)), options);
    return null;
  });
}
export async function stageSettingsAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(async (tx, options) => {
    const fields = formValues(form);
    if (fields.order) await reorderDealStages(tx, form.getAll("order").map(parseId), options);
    else if (!fields.id) await createDealStage(tx, fields.name, options);
    else if (fields.inOutlook !== undefined)
      await setDealStageInOutlook(
        tx,
        parseId(fields.id),
        z.enum(["true", "false"]).parse(fields.inOutlook) === "true",
        options,
      );
    else if (fields.active !== undefined)
      await setDealStageActive(
        tx,
        parseId(fields.id),
        z.enum(["true", "false"]).parse(fields.active) === "true",
        options,
      );
    else await renameDealStage(tx, parseId(fields.id), fields.name, options);
    return null;
  });
}

export async function mergeAction(input: MergeInput) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write((tx, options) =>
    mergeCustomers(
      tx,
      { a: revision(input.a), b: revision(input.b), choices: input.choices },
      options,
    ),
  );
}
export async function undoMergeAction(id: string) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write((tx, options) => undoCustomerMerge(tx, parseId(id), options));
}
export async function distinctAction(a: string, b: string, undo = false) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    await markCustomersDistinct(tx, parseId(a), parseId(b), options, undo);
    return null;
  });
}
export async function previewEraseAction(id: string) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () =>
    previewCustomerErase(await db(), parseId(id), { actor: (await selfServiceIdentity()).email }),
  );
}
export async function eraseAction(input: { id: string; expectedRevision: number; name: string }) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write((tx, options) =>
    eraseCustomer(tx, { ...revision(input), name: input.name }, options),
  );
}
export async function customerMailAction(enabled: boolean) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return write(async (tx, options) => {
    await setCustomerMail(tx, z.boolean().parse(enabled), options);
    return null;
  });
}
