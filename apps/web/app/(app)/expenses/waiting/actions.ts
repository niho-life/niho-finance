"use server";

import { saveDocument } from "@/lib/document-deals";
import { requireBooks } from "@/lib/books-guard";
import {
  cancelExpenseWait,
  getPrismaClient,
  loadExpenseWaitCandidates,
  registerExpenseWaitFromStatement,
  recordExpenseWait,
  type SimpleEntryFormInput,
  saveExpenseWait,
  undoExpenseWaitMatch,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const by = async () => ({ actor: await actor() });

async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

const saveSchema = z.object({
  requestId: z.string(),
  walletId: z.string(),
  form: z.unknown(),
  partnerName: z.string().nullable().optional(),
  documentId: z.string().nullable().optional(),
});
const reasonSchema = z.object({ reason: z.string() });

export async function saveExpenseWaitAction(
  values: unknown,
): Promise<ActionResult<{ id: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => saveExpenseWait(getPrismaClient(), saveSchema.parse(values), await by()),
    ({ id }) => ({ id }),
  );
}

export async function loadExpenseWaitCandidatesAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(() => loadExpenseWaitCandidates(getPrismaClient(), parseId(id)));
}

export async function registerExpenseWaitFromStatementAction(
  waitId: string,
  statementId: string,
): Promise<ActionResult<{ entryId: string; entryNo: number }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      registerExpenseWaitFromStatement(
        getPrismaClient(),
        parseId(waitId),
        parseId(statementId),
        await by(),
      ),
    ({ entry }) => ({ entryId: entry.id, entryNo: entry.no }),
  );
}

const paymentSchema = z.enum(["cash", "owner", "unpaid"]);
const entryValuesSchema = z.record(z.string(), z.unknown());

export async function recordExpenseWaitAction(
  reference: { id: string; updatedAt: string },
  method: unknown,
  values: unknown,
  assetDecision?: unknown,
  dealId?: unknown,
): Promise<ActionResult<{ id: string; no: number; openTradeId?: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const options = await by();
      return saveDocument(
        getPrismaClient(),
        (tx) =>
          recordExpenseWait(
            tx,
            { id: parseId(reference.id), updatedAt: z.iso.datetime().parse(reference.updatedAt) },
            paymentSchema.parse(method),
            entryValuesSchema.parse(values) as SimpleEntryFormInput,
            { ...options, assetDecision },
          ),
        "journal",
        options,
        dealId,
      );
    },
    ({ id, no, openTradeId }) => ({ id, no, ...(openTradeId ? { openTradeId } : {}) }),
  );
}

export async function cancelExpenseWaitAction(
  id: string,
  values: unknown,
): Promise<ActionResult<null>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const { reason } = reasonSchema.parse(values);
      await cancelExpenseWait(getPrismaClient(), parseId(id), reason, await by());
    },
    () => null,
  );
}

export async function undoExpenseWaitMatchAction(
  id: string,
): Promise<ActionResult<{ reversalNo: number; reversalDate: string }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => undoExpenseWaitMatch(getPrismaClient(), parseId(id), await by()),
    (result) => ({ reversalNo: result.reversalNo, reversalDate: result.reversalDate }),
  );
}
