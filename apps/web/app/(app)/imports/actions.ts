"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  getPrismaClient,
  removeNihoAppWalletLink,
  saveNihoAppWalletLink,
  importCsv,
  inspectStatementFile,
  intakeStatementFile,
  type StatementInspection,
  type ImportOutcome,
  cancelImportBatch,
  settleAfterImport,
  statementMailSender,
  MAX_CSV_FILE_BYTES,
  previewCsvImport,
  removeStripeAccountLink,
  saveStripeAccountLink,
  SettingsError,
  syncStripeWallet,
  updateWalletImporter,
  type CsvImportPreview,
  type StripeAccountLinkInput,
  type WalletImporterInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { keepImportFileAsDocument } from "@/lib/documents/import-evidence";
import { runNihoAppSync } from "@/lib/niho-app/sync";
import type {
  CsvImported,
  CsvPreviewView,
  StripeSyncView,
  StatementInspectionView,
  StatementIntakeView,
} from "./_lib/types";

/*
 * Server Actions of /imports (12-imports §1, §4.4). The repository validates every input with its
 * Zod schemas and writes through `@niho-finance/db` with the audit log (as `NIHO_FINANCE_ACTOR`).
 * The CSV file comes with every call (the preview and the import each read it; nothing is kept on
 * the server in between). Expected failures come back as `{ ok: false }`, never thrown.
 */

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });

/** Form values from the client: a plain object (the repository checks every field). */
const valuesSchema = z.record(z.string(), z.unknown());

async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  // The import list, the history, the wallets' 取込形式 and the result pages read what changed.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

/** A malformed request (not a typing mistake): `toActionError` turns it into the shape error. */
function shapeError(field: string, input: unknown): ZodError {
  return new ZodError([{ code: "custom", path: [field], message: "Malformed form value", input }]);
}

function textValue(formData: FormData, name: string): string {
  const value = formData.get(name);
  if (value === null) return "";
  if (typeof value !== "string") throw shapeError(name, value);
  return value;
}

/** The mapping of 汎用 as JSON text; "" when the server should use the wallet's saved one. */
function configValue(formData: FormData): unknown {
  const text = textValue(formData, "config").trim();
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw shapeError("config", text);
  }
}

/** walletId, file, format ("" = the saved or detected format) and config of the CSV form. */
async function csvInput(formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new SettingsError("ファイルを選んでください", { field: "file" });
  }
  if (file.size > MAX_CSV_FILE_BYTES) {
    throw new SettingsError("ファイルが大きすぎます（10 MB まで）", { field: "file" });
  }
  const format = textValue(formData, "format").trim();
  const section = z.coerce.number().int().nonnegative().parse(textValue(formData, "section"));
  return {
    section,
    walletId: textValue(formData, "walletId"),
    fileName: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
    format: format === "" ? null : format,
    config: configValue(formData),
  };
}

function toPreviewView(preview: CsvImportPreview): CsvPreviewView {
  const money = (value: bigint | null) => (value === null ? null : String(value));
  return {
    walletId: preview.walletId,
    fileName: preview.fileName,
    byteSize: preview.byteSize,
    encoding: preview.encoding,
    format: preview.format,
    detectedFormat: preview.detectedFormat,
    config: preview.config,
    guessed: preview.guessed,
    suggestedColumns: preview.suggestedColumns,
    unmappedDirection: preview.unmappedDirection,
    directionError: preview.directionError,
    directionValues: preview.directionValues,
    summary: {
      ...preview.summary,
      deposit: String(preview.summary.deposit),
      withdrawal: String(preview.summary.withdrawal),
    },
    table: preview.table,
    columnCount: preview.columnCount,
    rows: preview.rows.map((row) => ({
      externalId: row.externalId,
      txnDate: row.txnDate,
      amount: String(row.amount),
      descriptionRaw: row.descriptionRaw,
      counterpartyRaw: row.counterpartyRaw,
      balanceAfter: money(row.balanceAfter),
      duplicate: row.duplicate,
    })),
    rowCount: preview.rowCount,
    duplicateCount: preview.duplicateCount,
    carriedCount: preview.carriedCount,
    carriedMessage: preview.carriedMessage,
    failures: preview.failures,
    warnings: preview.warnings,
    period: preview.period,
    openingBalance: money(preview.openingBalance),
    closingBalance: money(preview.closingBalance),
    alreadyImported: preview.alreadyImported
      ? {
          batchId: preview.alreadyImported.batchId,
          executedAt: preview.alreadyImported.executedAt.toISOString(),
        }
      : null,
  };
}

// CSV ------------------------------------------------------------------------

function inspectionView({ imported, ...inspection }: StatementInspection): StatementInspectionView {
  return {
    ...inspection,
    imported: imported ? { ...imported, executedAt: imported.executedAt.toISOString() } : null,
  };
}

async function statementInput(formData: FormData) {
  const { bytes, fileName, walletId, section } = await csvInput(formData);
  return {
    bytes,
    fileName,
    walletId: walletId || null,
    section: formData.has("section") ? section : undefined,
  };
}

export async function inspectStatementFileAction(
  formData: FormData,
): Promise<ActionResult<StatementInspectionView[]>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () =>
    (await inspectStatementFile(prisma(), await statementInput(formData))).map(inspectionView),
  );
}

/** The sender on the screen, when the file is a mailed statement (12-imports §1.7). */
async function mailSender(formData: FormData, bytes: Uint8Array) {
  const mailId = textValue(formData, "mailId");
  return mailId ? statementMailSender(prisma(), mailId, bytes) : null;
}

async function keepStatement(
  outcome: ImportOutcome,
  input: { bytes: Uint8Array; fileName: string },
): Promise<CsvImported> {
  const { batchId, importedCount, duplicateCount } = outcome;
  if (batchId === null) throw new Error("importCsv returned no batch");
  await keepImportFileAsDocument(
    prisma(),
    {
      batchId,
      bytes: input.bytes,
      fileName: input.fileName,
    },
    await by(),
  );
  return { batchId, importedCount, duplicateCount };
}

export async function intakeStatementFileAction(
  formData: FormData,
): Promise<ActionResult<StatementIntakeView>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const input = await statementInput(formData);
    const { inspection, outcome } = await intakeStatementFile(
      prisma(),
      { ...input, section: input.section ?? 0 },
      {
        ...(await by()),
        statementSender: await mailSender(formData, input.bytes),
        afterImport: settleAfterImport,
      },
    );
    const saved = outcome ? await keepStatement(outcome, input) : null;
    if (saved) revalidatePath("/", "layout");
    return { inspection: inspectionView(inspection), outcome: saved };
  });
}

/** プレビュー: reads the file and writes nothing (no revalidation). */
export async function previewCsvImportAction(
  formData: FormData,
): Promise<ActionResult<CsvPreviewView>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () =>
    toPreviewView(await previewCsvImport(prisma(), await csvInput(formData))),
  );
}

/** 取り込む: the same fields as the preview, plus `rememberFormat`. */
export async function cancelImportBatchAction(
  id: string,
  reason: string,
): Promise<ActionResult<number>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => cancelImportBatch(prisma(), parseId(id), reason, await by()),
    (count) => count,
  );
}

export async function importCsvAction(formData: FormData): Promise<ActionResult<CsvImported>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const input = await csvInput(formData);
      const remember = textValue(formData, "rememberFormat");
      const outcome = await importCsv(
        prisma(),
        { ...input, rememberFormat: remember === "true" || remember === "on" },
        // 取込時の自動登録 (15 §11): the new lines an `autoPost` rule wins are settled in the import.
        {
          ...(await by()),
          statementSender: await mailSender(formData, input.bytes),
          afterImport: settleAfterImport,
        },
      );
      return keepStatement(outcome, input);
    },
    (saved) => saved,
  );
}

// 取込の設定 -------------------------------------------------------------------

/** 取込形式 of a bank / card / other wallet: `{ walletId, importer, importerConfig }`. */
export async function updateWalletImporterAction(values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      updateWalletImporter(prisma(), valuesSchema.parse(values) as WalletImporterInput, await by()),
    () => null,
  );
}

/** Stripe の接続: `{ walletId, stripeAccountId, secretName }` (the key's variable name, never the key). */
export async function saveStripeAccountLinkAction(values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      saveStripeAccountLink(
        prisma(),
        valuesSchema.parse(values) as StripeAccountLinkInput,
        await by(),
      ),
    () => null,
  );
}

/** 接続を外す: the lines and the history stay; the cursor goes with the connection. */
export async function removeStripeAccountLinkAction(walletId: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => removeStripeAccountLink(prisma(), { walletId: parseId(walletId) }, await by()),
    () => null,
  );
}

/**
 * 同期 of one Stripe wallet. A sync that failed (no key, an API error) is recorded as a batch and
 * comes back as `ok: true` with `error`; a wallet that cannot sync at all is `ok: false`.
 */
export async function syncStripeAction(walletId: string): Promise<ActionResult<StripeSyncView>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      syncStripeWallet(
        prisma(),
        { walletId: parseId(walletId) },
        { ...(await by()), afterImport: settleAfterImport },
      ),
    ({
      batchId,
      importedCount,
      duplicateCount,
      failedCount,
      error,
      carriedCount,
      carriedMessage,
    }) => ({
      carriedCount,
      carriedMessage,
      batchId,
      importedCount,
      duplicateCount,
      failedCount,
      error,
    }),
  );
}

export async function saveNihoAppLinkAction(
  walletId: string,
  spotId: string,
  settlement?: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      saveNihoAppWalletLink(
        prisma(),
        {
          walletId: parseId(walletId),
          spotId: z.string().parse(spotId),
          settlement: z.enum(["paypay", "spacemarket", "instabase"]).optional().parse(settlement),
        },
        await by(),
      ),
    () => null,
  );
}

export async function removeNihoAppLinkAction(walletId: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => removeNihoAppWalletLink(prisma(), parseId(walletId), await by()),
    () => null,
  );
}

export async function syncNihoAppAction(walletId: string): Promise<ActionResult<StripeSyncView>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => runNihoAppSync(prisma(), await actor(), parseId(walletId)),
    ({
      batchId,
      importedCount,
      duplicateCount,
      failedCount,
      error,
      carriedCount,
      carriedMessage,
    }) => ({
      carriedCount,
      carriedMessage,
      batchId,
      importedCount,
      duplicateCount,
      failedCount,
      error,
    }),
  );
}
