"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  getPrismaClient,
  importCashPlanLines,
  previewCashPlanImport,
  saveCashPlanLine,
  setCashPlanLineDeleted,
  settleCashPlanLine,
  todayInJapan,
  type CashPlanLineInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction, payrollVisibility } from "@/lib/authz";

function refreshCashPlan() {
  revalidatePath("/reports/cashflow");
  revalidatePath("/books");
}

export async function saveCashPlanLineAction(
  id: string | null,
  data: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    const value = (name: string) => {
      const entry = data.get(name);
      return typeof entry === "string" ? entry.trim() : "";
    };
    const percent = value("growthPercent");
    const rate = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(percent || "0");
    if (!rate)
      return { ok: false, error: "増減率は小数点以下2桁まで入力してください", fieldErrors: {} };
    const [, sign, whole, fraction] = rate;
    const growthBps =
      (sign === "-" ? -1 : 1) * (Number(whole) * 100 + Number((fraction ?? "").padEnd(2, "0")));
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
        growthBps,
        timing: value("timing") === "" ? null : Number(value("timing")),
        accountId: value("accountId") || null,
        partnerId: value("partnerId") || null,
        segmentId: value("segmentId") || null,
        counterparty: value("counterparty") || null,
        insured: value("insured") === "on",
      },
      { actor: await actor(), ...(await payrollVisibility()) },
    );
    refreshCashPlan();
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}

export async function settleCashPlanLineAction(
  id: string,
  updatedAt: string,
  settled: boolean,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    await settleCashPlanLine(
      getPrismaClient(),
      id,
      settled ? todayInJapan().slice(0, 7) : null,
      updatedAt,
      { actor: await actor() },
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
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    await setCashPlanLineDeleted(getPrismaClient(), id, deleted, {
      actor: await actor(),
      ...(await payrollVisibility()),
    });
    refreshCashPlan();
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}

export async function previewCashPlanImportAction(
  text: string,
): Promise<ActionResult<Awaited<ReturnType<typeof previewCashPlanImport>>>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    const data = await previewCashPlanImport(getPrismaClient(), text, {
      actor: await actor(),
      ...(await payrollVisibility()),
    });
    return { ok: true, data };
  } catch (error) {
    return toActionError(error);
  }
}

export async function importCashPlanAction(text: string, revision: number): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    await importCashPlanLines(getPrismaClient(), text, revision, {
      actor: await actor(),
      ...(await payrollVisibility()),
    });
    refreshCashPlan();
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}
