import { documentsResource } from "../resources";
import {
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  extensionForMime,
  type CalendarDate,
} from "@niho-finance/ledger";
import {
  type Db,
  type Prisma,
  DuplicateExternalIdError,
  lockDocument,
  lockExternalId,
  listExternalIds,
  setExternalId,
  payrollEntryWhere,
  fromDbDateOrNull,
} from "@niho-finance/db";
import { getEvidenceStorages, StoredFileNotFoundError } from "@niho-finance/storage";
import { prepareDocument } from "@niho-finance/storage/save";
import { z } from "zod";
import { ApiError } from "../errors";
import {
  dateRange,
  dates,
  externalIdField,
  pageInput,
  pageOf,
  pageOutput,
  safeYen,
  updated,
  yen,
} from "../fields";
import { defineOperation, type OperationContext, type OperationGroup } from "../operation";
import { missing, numberedIds, numbers } from "./books";
import { onePartner, partnerError, partnerIdOf, partnerSchema } from "./entries";

const read = { method: "GET", scope: "documents:read", access: "viewer", feature: null } as const;
const id = z.string();
const kind = z.enum(DOCUMENT_KINDS);
const status = z.enum(DOCUMENT_STATUSES);
const content = z
  .base64()
  .refine(
    (value) => Buffer.from(value, "base64").toString("base64") === value,
    "base64 の形式を確かめてください",
  );
const summary = z.object({
  id,
  externalId: externalIdField.nullable(),
  kind,
  status,
  fileName: z.string(),
  mime: z.string(),
  txnDate: z.iso.date().nullable(),
  amount: yen.nullable(),
  partnerId: id.nullable(),
  note: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
const select = {
  id: true,
  kind: true,
  status: true,
  originalName: true,
  mime: true,
  txnDate: true,
  amount: true,
  partnerId: true,
  note: true,
  updatedAt: true,
  storageKey: true,
  staging: true,
} as const;
type Row = Prisma.DocumentGetPayload<{ select: typeof select }>;

export function visibleDocument(context: OperationContext): Prisma.DocumentWhereInput {
  return {
    discardedAt: null,
    ...(!context.scopes.includes("payroll:read") && {
      links: {
        none: {
          OR: [
            { journalEntry: payrollEntryWhere },
            { walletTransaction: { journalEntry: payrollEntryWhere } },
          ],
        },
      },
      NOT: { payableEntry: payrollEntryWhere },
    }),
  };
}
async function document(db: Db, id: string, context: OperationContext) {
  const row = await db.document.findFirst({ where: { id, ...visibleDocument(context) }, select });
  return row ?? missing();
}
function fileName(row: Row) {
  return row.originalName ?? row.id + "." + (extensionForMime(row.mime) ?? "bin");
}
function describe(row: Row, externalId: string | null) {
  return {
    id: row.id,
    externalId,
    kind: row.kind,
    status: row.status,
    fileName: fileName(row),
    mime: row.mime,
    txnDate: fromDbDateOrNull(row.txnDate),
    amount: row.amount === null ? null : safeYen(row.amount),
    partnerId: row.partnerId,
    note: row.note,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const list = defineOperation({
  ...read,
  name: "documents.list",
  summary: "証憑の一覧",
  path: "/documents",
  input: z.strictObject({
    ...pageInput,
    ...dates,
    ...updated,
    status: status.optional(),
    externalId: externalIdField.optional(),
  }),
  output: pageOutput(summary),
  async run(db, input, context) {
    const ids = await numberedIds(db, context, "document", input.externalId);
    const where = {
      ...visibleDocument(context),
      id: ids ? { in: ids } : undefined,
      status: input.status,
      txnDate: input.from || input.to ? dateRange(input) : undefined,
      updatedAt: input.updatedFrom ? { gte: new Date(input.updatedFrom) } : undefined,
    };
    if (
      input.after &&
      !(await db.document.findFirst({
        where: { AND: [where, { id: input.after }] },
        select: { id: true },
      }))
    )
      throw new ApiError(
        "invalid_request",
        "続きの位置が見つかりません。after を付けずに読み直してください",
      );
    const rows = await db.document.findMany({
      where,
      select,
      orderBy: { id: "asc" },
      cursor: input.after ? { id: input.after } : undefined,
      skip: input.after ? 1 : 0,
      take: input.limit + 1,
    });
    const page = pageOf(rows, { limit: input.limit }, (row) => row.id);
    const refs = await numbers(
      db,
      context,
      "document",
      page.items.map((row) => row.id),
    );
    return { ...page, items: page.items.map((row) => describe(row, refs.get(row.id) ?? null)) };
  },
});
const get = defineOperation({
  ...read,
  name: "documents.get",
  summary: "証憑の詳細",
  path: "/documents/{id}",
  input: z.strictObject({ id }),
  output: summary,
  async run(db, { id }, context) {
    const row = await document(db, id, context);
    return describe(row, (await numbers(db, context, "document", [id])).get(id) ?? null);
  },
});
const file = defineOperation({
  ...read,
  conflict: true,
  name: "documents.file",
  summary: "証憑の原本",
  path: "/documents/{id}/file",
  input: z.strictObject({ id }),
  output: z.object({ fileName: z.string(), mime: z.string(), content: z.base64() }),
  async run(db, { id }, context) {
    const row = await document(db, id, context);
    if (row.staging !== null) throw new ApiError("conflict", "写真はまだ本保管されていません");
    try {
      const bytes = await getEvidenceStorages().kept.read(row.storageKey);
      return {
        fileName: fileName(row),
        mime: row.mime,
        content: Buffer.from(bytes).toString("base64"),
      };
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) return missing();
      throw error;
    }
  },
});
const create = defineOperation({
  ...read,
  method: "POST",
  scope: "documents:write",
  access: "accountant",
  entity: "document",
  status: 201,
  bodyLimitMB: 14,
  name: "documents.create",
  summary: "証憑の登録",
  path: "/documents",
  input: z
    .strictObject({
      ...partnerSchema.shape,
      content: content.describe("base64、元のファイルは 10 MB まで"),
      fileName: z.string().min(1),
      mime: z.string(),
      kind,
      txnDate: z.iso.date().optional(),
      amount: yen.optional(),
      note: z.string().optional(),
      externalId: externalIdField.optional(),
    })
    .refine(onePartner, partnerError),
  output: z.object({ id, duplicate: z.boolean() }),
  async prepare(db, input, context) {
    const bytes = Buffer.from(input.content, "base64");
    if (bytes.length > 10 * 1024 * 1024)
      throw new ApiError("payload_too_large", "ファイルは 10 MB までにしてください");
    return prepareDocument(
      db,
      {
        bytes,
        mime: input.mime,
        originalName: input.fileName,
        kind: input.kind,
        txnDate: input.txnDate as CalendarDate | undefined,
        amount: input.amount === undefined ? undefined : BigInt(input.amount),
        partnerId: await partnerIdOf(db, context, input),
        note: input.note,
        source: "upload",
      },
      { actor: context.actor, storage: getEvidenceStorages().kept, now: context.now },
    );
  },
  async run(tx, { externalId }, context, register) {
    const kind = { integrationId: context.integrationId, entity: "document" };
    const taken = externalId && (await lockExternalId(tx, kind, externalId));
    const { documentId, duplicate } = await register(tx);
    if (duplicate) {
      // Two new numbers for an unnumbered file must not replace each other.
      if (externalId && !taken) await lockDocument(tx, documentId);
      await document(tx, documentId, context);
    }
    if (externalId && taken !== documentId) {
      if (duplicate && (await listExternalIds(tx, kind, [documentId])).has(documentId))
        throw new DuplicateExternalIdError(externalId, documentId);
      if (taken) {
        await document(tx, taken, context);
        throw new DuplicateExternalIdError(externalId, taken);
      }
      await setExternalId(tx, kind, documentId, externalId, context);
    }
    return { id: documentId, duplicate };
  },
});
export const documentsOperations = {
  resource: documentsResource.resource,
  label: documentsResource.label,
  operations: [list, get, file, create],
} as const satisfies OperationGroup;
