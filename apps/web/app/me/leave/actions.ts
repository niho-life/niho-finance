"use server";
import {
  getPrismaClient,
  previewLeaveRequest,
  requestLeave,
  requestLeaveCancellation,
  reviewLeaveRequest,
  cancelLeaveRequest,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

async function applicant() {
  const actor = await selfServiceIdentity();
  if (!actor.employeeId) throw new SettingsError("従業員の登録を確認してください");
  return { actor, employeeId: actor.employeeId };
}

export async function previewLeave(input: {
  startsOn: string;
  endsOn?: string;
  unit: string;
  kind: string;
  workOn?: string;
  minutes?: number;
  specialLeaveTypeId?: string;
}) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const { actor, employeeId } = await applicant();
    return previewLeaveRequest(getPrismaClient(), actor, employeeId, input);
  });
}

export async function submitLeave(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const { actor, employeeId } = await applicant();
    const row = await requestLeave(getPrismaClient(), actor, employeeId, formValues(form));
    revalidatePath("/", "layout");
    return row.approvalSkipped ? "記録しました" : "申請しました";
  });
}

export async function reviewLeave(
  id: string,
  expectedRevision: number,
  decision: "approve" | "return" | "withdraw",
  reason: string,
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    await reviewLeaveRequest(getPrismaClient(), {
      actor,
      id: parseId(id),
      expectedRevision,
      decision,
      reason,
    });
    revalidatePath("/", "layout");
    return { approve: "承認しました", return: "差し戻しました", withdraw: "取り下げました" }[
      decision
    ];
  });
}

export async function requestCancellation(id: string, expectedRevision: number) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    const result = await requestLeaveCancellation(getPrismaClient(), {
      actor,
      id: parseId(id),
      expectedRevision,
    });
    revalidatePath("/", "layout");
    return result.approvalSkipped ? "取り消しました" : "取り消しを申請しました";
  });
}

export async function cancelLeave(id: string, expectedRevision: number, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    await cancelLeaveRequest(
      getPrismaClient(),
      { actor, id: parseId(id), expectedRevision },
      formValues(form).reason ?? "",
    );
    revalidatePath("/", "layout");
    return "取り消しました";
  });
}
