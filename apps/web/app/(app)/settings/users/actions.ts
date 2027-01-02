"use server";

import {
  createUser,
  getPrismaClient,
  getCompanyFeatures,
  SettingsError,
  setUserActive,
  setUserEmployeeLink,
  setDefaultExpenseApprover,
  updateUser,
  type UserCreateInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, inlinePatch, parseBoolean, parseId } from "@/lib/action-result";
import type { ActionResult, RowValues } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

/*
 * Server Actions of 設定 › 利用者 (23-users-and-expenses §4). Every one is 管理者 only. The repository
 * keeps one active 管理者, refuses deactivating oneself and writes the audit log (`user.*`) as the
 * signed-in user; expected failures come back as `{ ok: false }` with the field of each problem.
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
  // The list, the settings index (有効 n 人) and the navigation of the user whose role changed.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

/** 管理者として登録 (23 §2, §4): `authorizeAction` registers the first 管理者 on a book without users. */
export async function registerFirstOwnerAction(): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}

/** 追加: メール・名前・役割 (default 閲覧). */
export async function createUserAction(
  values: unknown,
): Promise<ActionResult<{ email: string; name: string | null }>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(
    async () => {
      const valuesRecord = valuesSchema.parse(values);
      const input = valuesRecord as UserCreateInput;
      const role = z.enum(["accountant", "viewer", "employee"]).default("viewer").parse(input.role);
      const customerAccess =
        valuesRecord.customerAccess === "on" || valuesRecord.customerAccess === true;
      if (
        (customerAccess || role === "employee") &&
        !(await getCompanyFeatures(prisma())).customers
      )
        throw new SettingsError("顧客・案件をオンにしてください");
      return createUser(
        prisma(),
        {
          email: input.email,
          name: input.name,
          role,
          customerAccess,
          employeeId: role === "employee" ? input.employeeId : null,
          payrollAccess: valuesRecord.payrollAccess === "on" || valuesRecord.payrollAccess === true,
        },
        await by(),
      );
    },
    (user) => ({ email: user.email, name: user.name }),
  );
}

/** 名前 (blur / Enter) or 役割 (change) of a row. */
export async function updateUserAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(
    async () => {
      if (patch.customerAccess !== undefined && !(await getCompanyFeatures(prisma())).customers)
        throw new SettingsError("顧客・案件をオンにしてください");
      return updateUser(
        prisma(),
        {
          ...inlinePatch(id, patch, [
            "name",
            "role",
            "customerAccess",
            "payrollAccess",
            "defaultSegmentId",
            "managerId",
          ]),
          customerAccess: z.boolean().optional().parse(patch.customerAccess),
          payrollAccess: z.boolean().optional().parse(patch.payrollAccess),
        },
        await by(),
      );
    },
    (user) => ({
      name: user.name ?? "",
      role: user.role,
      employeeId: user.employeeId ?? "",
      defaultSegmentId: user.defaultSegmentId ?? "",
      managerId: user.managerId ?? "",
    }),
  );
}

/** 無効にする / 有効にする. */
export async function setUserActiveAction(id: string, isActive: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(
    async () =>
      setUserActive(prisma(), { id: parseId(id), isActive: parseBoolean(isActive) }, await by()),
    () => null,
  );
}

export async function setDefaultExpenseApproverAction(id: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(
    async () => setDefaultExpenseApprover(prisma(), id === "" ? null : parseId(id), await actor()),
    () => null,
  );
}

export async function setUserEmployeeLinkAction(
  input: unknown,
): Promise<ActionResult<"saved" | "needs_confirmation">> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () => setUserEmployeeLink(prisma(), input, await by()));
  if (result.ok && result.data === "saved") revalidatePath("/", "layout");
  return result;
}
