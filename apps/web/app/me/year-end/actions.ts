"use server";

import { SELF_SERVICE_FILE_MAX_BYTES } from "@niho-finance/ledger";
import {
  withdrawOwnYearEndSubmission,
  getPrismaClient,
  saveOwnYearEndSubmission,
  saveYearEndFile,
  requestOwnYearEndReturnSubmission,
} from "@niho-finance/db";
import {
  earthquakeDeduction,
  findYearEndTable,
  lifeInsuranceDeduction,
} from "@niho-finance/payroll";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attemptPayroll } from "@/app/(app)/payroll/_lib/errors";
import { parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { getReader } from "@/lib/reader/provider";

const OCR_FIELDS = {
  newGeneral: ["life", "一般の生命保険料 新制度の申告額"],
  oldGeneral: ["life", "一般の生命保険料 旧制度の申告額"],
  medical: ["life", "介護医療保険料の申告額"],
  newPension: ["life", "個人年金保険料 新制度の申告額"],
  oldPension: ["life", "個人年金保険料 旧制度の申告額"],
  earthquake: ["earthquake", "地震保険料の申告額"],
  oldLongTerm: ["earthquake", "旧長期損害保険料の申告額"],
} as const;

export async function saveOwnYearEndAction(values: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const employeeId = user.employeeId;
  if (!employeeId)
    return { ok: false as const, error: "従業員の登録を経理に確認してください", fieldErrors: {} };
  const result = await attemptPayroll(() =>
    saveOwnYearEndSubmission(getPrismaClient(), employeeId, values, { actor: user.email }),
  );
  if (result.ok && result.data.status === "submitted") revalidatePath("/me/year-end");
  return result;
}

export async function uploadYearEndFileAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const employeeId = user.employeeId;
  const file = form.get("file");
  const id = form.get("id");
  if (
    !employeeId ||
    typeof id !== "string" ||
    !(file instanceof File) ||
    file.size < 1 ||
    file.size > SELF_SERVICE_FILE_MAX_BYTES
  ) {
    return {
      ok: false as const,
      error: "10 MB 以下の写真か PDF を選んでください",
      fieldErrors: {},
    };
  }
  return attemptPayroll(async () => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const saved = await saveYearEndFile(
      getPrismaClient(),
      employeeId,
      id,
      form.get("category"),
      bytes,
      { actor: user.email },
    );
    const field = form.get("readField");
    const target =
      typeof field === "string" && Object.hasOwn(OCR_FIELDS, field)
        ? OCR_FIELDS[field as keyof typeof OCR_FIELDS]
        : null;
    let yen: number | null = null;
    if (form.get("read") === "yes" && target && target[0] === saved.category) {
      try {
        const reader = getReader();
        const raw = await reader?.readCertificateAmount?.({ bytes, mime: saved.mime }, target[1]);
        const checked = z
          .object({ yen: z.number().int().nonnegative().max(100_000_000).nullable() })
          .safeParse(raw);
        if (checked.success) yen = checked.data.yen;
      } catch {
        // The image has already been saved. Keep the typed value when reading is unavailable.
      }
    }
    return { ...saved, field: typeof field === "string" ? field : null, yen };
  });
}

const money = z.string().regex(/^\d+$/).transform(BigInt);
const insuranceInput = z.object({
  newGeneral: money,
  oldGeneral: money,
  medical: money,
  newPension: money,
  oldPension: money,
  under23Dependent: z.boolean(),
  earthquake: money,
  oldLongTerm: money,
});

export async function yearEndInsuranceEstimateAction(id: string, values: unknown, year: number) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  if (!user.employeeId)
    return { ok: false as const, error: "従業員の登録を確かめてください", fieldErrors: {} };
  const prisma = getPrismaClient();
  const request = await prisma.yearEndSubmission.findFirst({
    where: { id, year, employeeId: user.employeeId },
    select: { id: true },
  });
  if (!request)
    return { ok: false as const, error: "年末調整の依頼を開いてください", fieldErrors: {} };
  return attemptPayroll(() => {
    const insurance = insuranceInput.parse(values);
    const table = findYearEndTable(year);
    const life = lifeInsuranceDeduction(table, insurance, insurance.under23Dependent);
    return Promise.resolve((life.total + earthquakeDeduction(table, insurance)).toString());
  });
}

export async function withdrawOwnYearEndAction(id: string, revision: number) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  if (!user.employeeId)
    return { ok: false as const, error: "従業員の登録を確認してください", fieldErrors: {} };
  const result = await attemptPayroll(() =>
    withdrawOwnYearEndSubmission(getPrismaClient(), user.employeeId!, id, revision, user.email),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function requestOwnYearEndReturnAction(id: string, revision: number) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  if (!user.employeeId)
    return { ok: false as const, error: "従業員の登録を確認してください", fieldErrors: {} };
  const result = await attemptPayroll(() =>
    requestOwnYearEndReturnSubmission(
      getPrismaClient(),
      user.employeeId!,
      parseId(id),
      revision,
      user.email,
    ),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
