"use server";

import {
  attendanceTemplate,
  getPrismaClient,
  previewAttendance,
  saveAttendance,
} from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../../_lib/errors";

function fileOf(form: FormData) {
  const file = form.get("file");
  return file instanceof File && file.size > 0 && file.size <= 300_000 ? file : null;
}

export async function previewAttendanceAction(month: string, form: FormData, choices: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const file = fileOf(form);
  if (!file)
    return { ok: false as const, error: "300 KB 以下の勤怠 CSV を選んでください", fieldErrors: {} };
  return attemptPayroll(async () =>
    previewAttendance(getPrismaClient(), month, new Uint8Array(await file.arrayBuffer()), choices),
  );
}

export async function saveAttendanceAction(month: string, form: FormData, choices: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const file = fileOf(form);
  if (!file)
    return { ok: false as const, error: "300 KB 以下の勤怠 CSV を選んでください", fieldErrors: {} };
  return attemptPayroll(async () =>
    saveAttendance(getPrismaClient(), month, new Uint8Array(await file.arrayBuffer()), choices, {
      actor: await actor(),
    }),
  );
}

export async function attendanceTemplateAction(month: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(() => attendanceTemplate(getPrismaClient(), month));
}
