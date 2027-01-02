import { appendAuditLog, type Db } from "./audit";
import { todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { lockSettings, runInTransaction } from "./transaction";
import type { UserRole } from "./users";
import { userDisplayName } from "./users";

interface ApproverCandidate {
  id: string;
  role: UserRole;
  isActive: boolean;
}
export const NO_EXPENSE_APPROVER = "承認する人がいません。管理者に承認者の設定を頼んでください";

export function chooseExpenseApprover(
  claimantId: string,
  manager: ApproverCandidate | null,
  fallback: ApproverCandidate | null,
): string | null {
  const valid = (user: ApproverCandidate | null) =>
    user?.isActive && user.id !== claimantId && user.role !== "viewer";
  if (valid(manager) && (fallback?.id !== claimantId || manager?.role === "owner")) {
    return manager?.id ?? null;
  }
  return valid(fallback) && fallback?.role === "owner" ? fallback.id : null;
}

const select = {
  id: true,
  email: true,
  name: true,
  isActive: true,
  role: true,
  employee: { select: { leftOn: true } },
} as const;

function approver(row: {
  id: string;
  role: UserRole;
  isActive: boolean;
  employee: { leftOn: Date | null } | null;
}): ApproverCandidate {
  const leftOn = row.employee?.leftOn;
  return {
    id: row.id,
    role: row.role,
    isActive: row.isActive && (!leftOn || leftOn >= toDbDate(todayInJapan())),
  };
}

export async function getDefaultExpenseApprover(db: Db) {
  const selected = await db.user.findFirst({ where: { defaultExpenseApprover: true }, select });
  return selected && approver(selected).isActive && selected.role === "owner"
    ? { id: selected.id, name: userDisplayName(selected) }
    : null;
}

export async function getEffectiveExpenseApprover(db: Db) {
  const selected = await getDefaultExpenseApprover(db);
  if (selected) return selected;
  const fallback = await db.user.findFirst({
    where: {
      role: "owner",
      isActive: true,
      OR: [
        { employee: null },
        { employee: { leftOn: null } },
        { employee: { leftOn: { gte: toDbDate(todayInJapan()) } } },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select,
  });
  return fallback ? { id: fallback.id, name: userDisplayName(fallback) } : null;
}

export const APPROVAL_SKIPPED_LABEL = "承認なし（承認できる人がいない）";

export async function resolveRequestApproval(
  db: Db,
  claimantId: string,
): Promise<{ kind: "approval"; approverId: string } | { kind: "skipped"; approverId: null }> {
  const [claimant, fallback] = await Promise.all([
    db.user.findUnique({ where: { id: claimantId }, select: { ...select, manager: { select } } }),
    db.user.findFirst({ where: { defaultExpenseApprover: true }, select }),
  ]);
  if (!claimant || !approver(claimant).isActive || claimant.role === "viewer") {
    throw new SettingsError(NO_EXPENSE_APPROVER);
  }
  const id = chooseExpenseApprover(
    claimantId,
    claimant.manager ? approver(claimant.manager) : null,
    fallback ? approver(fallback) : null,
  );
  if (id) return { kind: "approval", approverId: id };

  const owner = await db.user.findFirst({
    where: {
      id: { not: claimantId },
      role: "owner",
      isActive: true,
      OR: [
        { employee: null },
        { employee: { leftOn: null } },
        { employee: { leftOn: { gte: toDbDate(todayInJapan()) } } },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (owner) return { kind: "approval", approverId: owner.id };
  if (claimant.role === "owner" || claimant.role === "accountant") {
    return { kind: "skipped", approverId: null };
  }
  throw new SettingsError(NO_EXPENSE_APPROVER);
}

export async function resolveExpenseApprover(db: Db, claimantId: string): Promise<string> {
  const { approverId } = await resolveRequestApproval(db, claimantId);
  if (!approverId) throw new SettingsError(NO_EXPENSE_APPROVER);
  return approverId;
}

export function setDefaultExpenseApprover(db: Db, selectedId: string | null, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "users");
    const current = await tx.user.findFirst({
      where: { defaultExpenseApprover: true },
      select: { id: true },
    });
    if (selectedId) {
      const candidate = await tx.user.findUnique({
        where: { id: selectedId },
        select,
      });
      if (!candidate || !approver(candidate).isActive || candidate.role !== "owner") {
        throw new SettingsError("有効な管理者を選んでください");
      }
    }
    if ((current?.id ?? null) === selectedId) return;
    if (current)
      await tx.user.update({ where: { id: current.id }, data: { defaultExpenseApprover: false } });
    if (selectedId)
      await tx.user.update({ where: { id: selectedId }, data: { defaultExpenseApprover: true } });
    await appendAuditLog(tx, {
      actor,
      entity: "user",
      action: "user.expense_approver",
      entityId: selectedId ?? current?.id ?? null,
      before: { defaultExpenseApproverId: current?.id ?? null },
      after: { defaultExpenseApproverId: selectedId },
    });
  });
}

/** The person applying for expenses: an active user who has not left. */
export async function requireExpenseUser(
  db: Db,
  actor: { id: string; email: string; role: UserRole },
) {
  const user = await db.user.findFirst({
    where: { id: actor.id, email: actor.email, isActive: true, role: actor.role },
    select: { employee: { select: { leftOn: true, isActive: true } } },
  });
  if (
    !user ||
    actor.role === "viewer" ||
    user.employee?.isActive === false ||
    (user.employee?.leftOn && user.employee.leftOn < toDbDate(todayInJapan()))
  )
    throw new SettingsError("経費の申請を利用できません");
}
