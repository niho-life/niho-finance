// Requires features: customers
import type { ActorOptions } from "./actor-types";
import type { Db } from "./audit";
import { type ImportRow } from "./customer-import-read";
import { addRow, insertCustomerRows, matches, target, intakeTags } from "./customer-import";
import { customerSchema, customerContactSchema } from "./customer-schemas";
import { active, customerActor, checkAssignee } from "./customers";
import { createCustomerTask, saveCustomerRecord } from "./customer-records";
import { SettingsError } from "./errors";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

export async function intakeCandidates(tx: Tx, row: ImportRow) {
  // A company type can occur inside the name. The first remaining character
  // is always present in search_text, even when the full key is split.
  const [name, ...keys] = intakeTags(row).map((tag) => tag.slice(tag.indexOf(":") + 1));
  const first = [...name!][0]!;
  const ids = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM customer WHERE deleted_at IS NULL AND erased_at IS NULL
    AND (strpos(search_text,${first})>0 OR string_to_array(search_text, E'\\n') && ${keys}::text[])
    ORDER BY id FOR UPDATE`;
  return tx.customer.findMany({
    where: { id: { in: ids.map((row) => row.id) } },
    include: { contacts: { where: active, orderBy: { id: "asc" } } },
  });
}

export function customerIntake(
  db: Db,
  input: { customer: unknown; contact?: unknown; record: object; task?: object },
  options: ActorOptions,
) {
  const customer = customerSchema.parse(input.customer);
  const contact = input.contact ? customerContactSchema.parse(input.contact) : null;
  if (contact && customer.kind !== "company")
    throw new SettingsError("連絡先は会社の顧客に指定してください");
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    await checkAssignee(tx, customer.assigneeId);
    await lockSettings(tx, "customerImport");
    const row: ImportRow = { number: 1, customer, contact, records: [], notices: [], reason: null };
    const candidates = await intakeCandidates(tx, row);
    const match = matches(candidates)(row);
    const existing = match.relation === "一致" ? match.existing : undefined;
    const state = target(row, existing);
    const { contactId } = addRow(state, row, new Date());
    await insertCustomerRows(tx, [state], null, user.id, options.actor, []);
    const { id, assigneeId } = state.customer.after;
    const record = await saveCustomerRecord(
      tx,
      { ...input.record, customerId: id, contactId },
      options,
    );
    const task = input.task
      ? await createCustomerTask(tx, id, { assigneeId, ...input.task }, options)
      : null;
    return { id, created: !existing, contactId, recordId: record.id, taskId: task?.id ?? null };
  });
}
