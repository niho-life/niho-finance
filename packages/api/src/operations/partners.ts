import { partnersResource } from "../resources";
import {
  createPartner,
  DuplicateExternalIdError,
  findByExternalId,
  getPartner,
  listExternalIds,
  lockSettings,
  setExternalId,
  updatePartner,
  type Db,
  type Tx,
} from "@niho-finance/db";
import { normalizeInvoiceRegistrationNumber, PARTNER_KINDS } from "@niho-finance/ledger";
import { z } from "zod";
import { accountIdOf, segmentIdOf } from "../codes";
import { ApiError } from "../errors";
import { externalIdField, pageInput, pageOutput } from "../fields";
import { defineOperation, type OperationContext, type OperationGroup } from "../operation";

const ENTITY = "partner";

const partnerOutput = z
  .object({
    id: z.string(),
    externalId: z.string().nullable(),
    name: z.string(),
    nameKana: z.string().nullable(),
    kind: z.enum(PARTNER_KINDS),
    invoiceRegistrationNumber: z.string().nullable(),
    defaultAccountCode: z.string().nullable(),
    defaultSegmentCode: z.string().nullable(),
    defaultTaxCategoryCode: z.string().nullable(),
    isActive: z.boolean(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: "Partner" });
type PartnerOutput = z.output<typeof partnerOutput>;

const idField = z.string().describe("取引先の ID");
const registrationNumberField = z.string().describe("適格請求書発行事業者の登録番号");
const requiredFields = {
  name: z.string(),
  kind: z.enum(PARTNER_KINDS).describe("customer 売上先、vendor 仕入先、both 両方、other その他"),
};
const optionalFields = {
  nameKana: z.string().nullable().optional(),
  invoiceRegistrationNumber: registrationNumberField.nullable().optional(),
  defaultAccountCode: z.string().nullable().optional(),
  defaultSegmentCode: z.string().nullable().optional(),
  defaultTaxCategoryCode: z.string().nullable().optional(),
};

const kindOf = ({ integrationId }: OperationContext) => ({ integrationId, entity: ENTITY });

/** What the functions of packages/db take in place of the codes. */
async function withIds<
  Input extends {
    defaultAccountCode?: string | null | undefined;
    defaultSegmentCode?: string | null | undefined;
  },
>(db: Db, { defaultAccountCode, defaultSegmentCode, ...input }: Input) {
  return {
    ...input,
    defaultAccountId: await accountIdOf(db, defaultAccountCode, "defaultAccountCode"),
    defaultSegmentId: await segmentIdOf(db, defaultSegmentCode, "defaultSegmentCode"),
  };
}

/** The partners with these IDs, in the order of the IDs. */
async function readPartners(
  db: Db,
  ids: readonly string[],
  context: OperationContext,
): Promise<PartnerOutput[]> {
  const rows = await db.partner.findMany({
    where: { id: { in: [...ids] } },
    orderBy: { id: "asc" },
    include: {
      defaultAccount: { select: { code: true } },
      defaultSegment: { select: { code: true } },
      // The ones merged into it: a number given before the merge still means this partner.
      aliases: { select: { id: true }, orderBy: { id: "asc" } },
    },
  });
  const numbers = await listExternalIds(
    db,
    kindOf(context),
    rows.flatMap((row) => [row.id, ...row.aliases.map(({ id }) => id)]),
  );
  return rows.map((row) => ({
    id: row.id,
    externalId: [row, ...row.aliases].map(({ id }) => numbers.get(id)).find(Boolean) ?? null,
    name: row.name,
    nameKana: row.nameKana,
    kind: row.kind,
    invoiceRegistrationNumber: row.invoiceRegistrationNumber,
    defaultAccountCode: row.defaultAccount?.code ?? null,
    defaultSegmentCode: row.defaultSegment?.code ?? null,
    defaultTaxCategoryCode: row.defaultTaxCategoryCode,
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** `id`, or the partner it was merged into. */
async function readPartner(db: Db, id: string, context: OperationContext): Promise<PartnerOutput> {
  const current = await getPartner(db, id);
  const [partner] = current ? await readPartners(db, [current.id], context) : [];
  if (!partner) throw new ApiError("not_found", "取引先が見つかりません");
  return partner;
}

/**
 * Gives the partner the number, or takes it away (`null`). The ones merged into it lose theirs: a
 * partner has one number.
 */
async function setNumber(tx: Tx, id: string, number: string | null, context: OperationContext) {
  const aliases = await tx.partner.findMany({ where: { mergedIntoId: id }, select: { id: true } });
  for (const alias of aliases) await setExternalId(tx, kindOf(context), alias.id, null, context);
  await setExternalId(tx, kindOf(context), id, number, context);
  // The number is part of what the API returns: `updatedFrom` must find the change.
  await tx.partner.update({ where: { id }, data: { updatedAt: new Date() } });
}

const list = defineOperation({
  name: "partners.list",
  summary: "取引先の一覧",
  method: "GET",
  path: "/partners",
  scope: "partners:read",
  access: "viewer",
  feature: null,
  input: z.strictObject({
    externalId: externalIdField.optional(),
    invoiceRegistrationNumber: registrationNumberField.optional(),
    updatedFrom: z.iso.datetime().optional().describe("この時刻以後に変わった物（UTC）"),
    ...pageInput,
  }),
  output: pageOutput(partnerOutput),
  run: async (db, input, context) => {
    const { externalId, invoiceRegistrationNumber, updatedFrom, limit, after } = input;
    // No partner has the ID "": a number nobody has finds nothing.
    const numbered =
      externalId === undefined
        ? undefined
        : ((await findByExternalId(db, kindOf(context), externalId)) ?? "");
    const rows = await db.partner.findMany({
      where: {
        mergedIntoId: null,
        ...(numbered !== undefined && {
          OR: [{ id: numbered }, { aliases: { some: { id: numbered } } }],
        }),
        ...(invoiceRegistrationNumber !== undefined && {
          invoiceRegistrationNumber: normalizeInvoiceRegistrationNumber(invoiceRegistrationNumber),
        }),
        ...(updatedFrom !== undefined && { updatedAt: { gte: new Date(updatedFrom) } }),
        ...(after !== undefined && { id: { gt: after } }),
      },
      orderBy: { id: "asc" },
      take: limit + 1,
      select: { id: true },
    });
    const ids = rows.slice(0, limit).map((row) => row.id);
    return {
      items: await readPartners(db, ids, context),
      next: rows.length > limit ? (ids.at(-1) ?? null) : null,
    };
  },
});

const get = defineOperation({
  name: "partners.get",
  summary: "取引先 1 件",
  method: "GET",
  path: "/partners/{id}",
  scope: "partners:read",
  access: "viewer",
  feature: null,
  input: z.strictObject({ id: idField }),
  output: partnerOutput,
  run: (db, { id }, context) => readPartner(db, id, context),
});

const create = defineOperation({
  name: "partners.create",
  summary: "取引先の登録",
  method: "POST",
  path: "/partners",
  status: 201,
  scope: "partners:write",
  access: "accountant",
  feature: null,
  entity: ENTITY,
  input: z.strictObject({
    ...requiredFields,
    ...optionalFields,
    externalId: externalIdField.nullable().optional(),
  }),
  output: partnerOutput,
  run: async (tx, { externalId = null, ...input }, context) => {
    await lockSettings(tx, "partners");
    const taken = externalId && (await findByExternalId(tx, kindOf(context), externalId));
    if (externalId && taken) throw new DuplicateExternalIdError(externalId, taken);
    const { id } = await createPartner(tx, await withIds(tx, input), context);
    await setExternalId(tx, kindOf(context), id, externalId, context);
    return readPartner(tx, id, context);
  },
});

const update = defineOperation({
  name: "partners.update",
  summary: "取引先の変更（送った項目だけを直し、null で消す）",
  method: "PATCH",
  path: "/partners/{id}",
  status: 200,
  scope: "partners:write",
  access: "accountant",
  feature: null,
  entity: ENTITY,
  input: z.strictObject({
    id: idField,
    name: requiredFields.name.optional(),
    kind: requiredFields.kind.optional(),
    ...optionalFields,
    externalId: externalIdField.nullable().optional(),
  }),
  output: partnerOutput,
  run: async (tx, { externalId, ...input }, context) => {
    await lockSettings(tx, "partners");
    const before = await readPartner(tx, input.id, context);
    const { id } = await updatePartner(
      tx,
      { ...(await withIds(tx, input)), id: before.id },
      context,
    );
    if (externalId !== undefined && externalId !== before.externalId) {
      await setNumber(tx, id, externalId, context);
    }
    return readPartner(tx, id, context);
  },
});

const putExternal = defineOperation({
  name: "partners.put_external",
  summary: "先方の番号で取引先を登録か変更（無ければ作り、あれば送った項目を直す）",
  method: "PUT",
  path: "/partners/external/{externalId}",
  status: 200,
  scope: "partners:write",
  access: "accountant",
  feature: null,
  entity: ENTITY,
  input: z.strictObject({ externalId: externalIdField, ...requiredFields, ...optionalFields }),
  output: partnerOutput,
  run: async (tx, { externalId, ...input }, context) => {
    await lockSettings(tx, "partners");
    const found = await findByExternalId(tx, kindOf(context), externalId);
    const fields = await withIds(tx, input);
    if (found) {
      const { id } = await readPartner(tx, found, context);
      await updatePartner(tx, { ...fields, id }, context);
      return readPartner(tx, id, context);
    }
    const { id } = await createPartner(tx, fields, context);
    await setExternalId(tx, kindOf(context), id, externalId, context);
    return readPartner(tx, id, context);
  },
});

export const partnerOperations = {
  resource: partnersResource.resource,
  label: partnersResource.label,
  operations: [list, get, create, update, putExternal],
} as const satisfies OperationGroup;
