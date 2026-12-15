"use server";

import {
  getPrismaClient,
  importCashPlanLines,
  previewCashPlanImport,
  saveCashPlanLine,
  setCashPlanLineDeleted,
  type CashPlanLineInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { authorize } from "@/lib/authz";

function refreshCashPlan() {
  revalidatePath("/reports/cashflow");
  revalidatePath("/books");
}

export async function saveCashPlanLineAction(
  id: string | null,
  data: FormData,
): Promise<ActionResult> {
  try {
    const actor = await authorize("accountant");
    const value = (name: string) => {
      const entry = data.get(name);
      return typeof entry === "string" ? entry.trim() : "";
    };
    await saveCashPlanLine(
      getPrismaClient(),
      id,
      {
        name: value("name"),
        kind: value("kind") as CashPlanLineInput["kind"],
        direction: (value("direction") || "out") as CashPlanLineInput["direction"],
        amount: value("amount"),
        startMonth: value("startMonth"),
        endMonth: value("endMonth") || null,
        growthYen: value("growthYen") || "0",
        growthBps: Number(value("growthBps") || "0"),
        timing: value("timing") === "" ? null : Number(value("timing")),
        accountId: value("accountId") || null,
        partnerId: value("partnerId") || null,
        segmentId: value("segmentId") || null,
        counterparty: value("counterparty") || null,
        insured: value("insured") === "on",
      },
      { actor },
    );
    refreshCashPlan();
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}

export async function deleteCashPlanLineAction(
  id: string,
  deleted: boolean,
): Promise<ActionResult> {
  try {
    const actor = await authorize("accountant");
    await setCashPlanLineDeleted(getPrismaClient(), id, deleted, { actor });
    refreshCashPlan();
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}

export async function previewCashPlanImportAction(
  text: string,
): Promise<ActionResult<Awaited<ReturnType<typeof previewCashPlanImport>>>> {
  try {
    await authorize("accountant", { registerFirstOwner: false });
    return { ok: true, data: await previewCashPlanImport(getPrismaClient(), text) };
  } catch (error) {
    return toActionError(error);
  }
}

export async function importCashPlanAction(text: string, revision: number): Promise<ActionResult> {
  try {
    const actor = await authorize("accountant");
    await importCashPlanLines(getPrismaClient(), text, revision, { actor });
    refreshCashPlan();
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}
