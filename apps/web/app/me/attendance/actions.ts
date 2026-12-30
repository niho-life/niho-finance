"use server";

import {
  decideCorrection,
  getPrismaClient,
  getCompanyFeatures,
  punch,
  requestCorrection,
  SettingsError,
  withdrawCorrection,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import type { PunchKind } from "@niho-finance/payroll";
import { revalidatePath } from "next/cache";
import { readChange } from "@/components/attendance/change";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

async function attendanceActor() {
  if (!(await getCompanyFeatures(getPrismaClient())).attendance)
    throw new SettingsError("勤怠を有効にしてください");
  return selfServiceIdentity();
}

export async function punchAction(kind: PunchKind) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await attendanceActor();
    if (!actor.employeeId) throw new SettingsError("従業員の登録を確認してください");
    if (!["clock_in", "clock_out", "break_start", "break_end"].includes(kind))
      throw new SettingsError("打刻の種類を確認してください");
    try {
      const result = await punch(getPrismaClient(), {
        actor,
        employeeId: actor.employeeId,
        kind,
        now: new Date(),
      });
      revalidatePath("/", "layout");
      return result.punchedAt;
    } catch (error) {
      if (error instanceof RangeError) throw new SettingsError(error.message);
      throw error;
    }
  });
}

export async function requestCorrectionAction(
  workDate: CalendarDate,
  expectedRevision: number,
  form: FormData,
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await attendanceActor();
    if (!actor.employeeId) throw new SettingsError("従業員の登録を確認してください");
    const row = await requestCorrection(getPrismaClient(), {
      actor,
      employeeId: actor.employeeId,
      ...readChange(workDate, expectedRevision, form),
    });
    revalidatePath("/", "layout");
    return row.approvalSkipped ? "記録しました" : "申請しました";
  });
}

export async function reviewCorrectionAction(
  id: string,
  expectedRevision: number,
  decision: "approve" | "return" | "withdraw",
  reason: string,
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await attendanceActor();
    const input = { id: parseId(id), expectedRevision, actor };
    const db = getPrismaClient();
    if (decision === "withdraw") await withdrawCorrection(db, input);
    else if (decision === "return") await decideCorrection(db, { ...input, decision, reason });
    else if (decision === "approve") await decideCorrection(db, { ...input, decision });
    else throw new SettingsError("操作を確認してください");
    revalidatePath("/", "layout");
    return { approve: "承認しました", return: "差し戻しました", withdraw: "取り下げました" }[
      decision
    ];
  });
}
