"use server";

import {
  canHandlePayroll,
  getPrismaClient,
  importEmployeeCsv,
  previewEmployeeCsv,
  saveDirectoryEmployee,
  SettingsError,
} from "@niho-finance/db";
import { features } from "@/features";
import { revalidatePath } from "next/cache";
import { attempt, formValues } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";

async function options(csv = false): Promise<{ actor: string; role: "owner" | "accountant" }> {
  const user = await selfServiceIdentity();
  const features = await loadCompanyFeatures();
  if (
    (features.payroll
      ? !csv || !canHandlePayroll(user)
      : !(
          features.attendance ||
          features.paidLeave ||
          features.payables ||
          features.expenseRequests
        )) ||
    (user.role !== "owner" && user.role !== "accountant")
  )
    throw new SettingsError("従業員の登録先を確認してください");
  return { actor: user.email, role: user.role };
}

async function bytes(form: FormData) {
  const file = form.get("csv");
  if (!(file instanceof File) || file.size > 1_000_000)
    throw new SettingsError("CSV は 1 MB 以内にしてください");
  return new Uint8Array(await file.arrayBuffer());
}

function refresh() {
  revalidatePath("/employees");
  const employees = features
    .find((feature) => feature.nav?.payroll)
    ?.nav?.payroll?.sections.find((section) => section.key === "employees");
  if (employees) revalidatePath(employees.href);
  if (features.some((feature) => feature.hasAttendanceApprovals)) {
    revalidatePath("/attendance");
    revalidatePath("/leave");
  }
  revalidatePath("/settings/users");
}

export async function saveAction(id: string | null, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await saveDirectoryEmployee(getPrismaClient(), id, formValues(form), await options());
    refresh();
  });
}

export async function previewAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () =>
    previewEmployeeCsv(getPrismaClient(), await bytes(form), await options(true)),
  );
}

export async function importAction(form: FormData, version: string, lines: number[]) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const count = await importEmployeeCsv(
      getPrismaClient(),
      await bytes(form),
      version,
      lines,
      await options(true),
    );
    refresh();
    return count;
  });
}
