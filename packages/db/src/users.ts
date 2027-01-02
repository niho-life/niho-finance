/**
 * 利用者 (23-users-and-expenses §1–§4): who can use the books and with which role. The actor of a
 * request (the IAP-verified email, or `NIHO_FINANCE_ACTOR` locally) is matched with `User.email`;
 * on a book without users the first writer is registered as 管理者. Every write runs in one
 * transaction under the `users` advisory lock, keeps one active 管理者 at least and is in the audit
 * log (entity `user`). Rows are never deleted (無効にする) and an email never changes.
 */
import { z } from "zod";
import type { User, Prisma } from "./prisma";
import { todayInJapan, toDbDate } from "./dates";
import { appendAuditLog, type Db } from "./audit";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import type { ActorOptions } from "./actor-types";
import { idField } from "./schema-fields";
import {
  normalizeUserEmail,
  userActiveSchema,
  userCreateSchema,
  userUpdateSchema,
  type USER_ROLES,
  type UserActiveInput,
  type UserCreateInput,
  type UserUpdateInput,
} from "./user-schemas";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

// ---------------------------------------------------------------------------
// Roles (pure: the authorization of apps/web and its proxy use these)
// ---------------------------------------------------------------------------

/** 管理者 / 経理 / 閲覧 (`User.role`, the enum `user_role`). */
export type UserRole = (typeof USER_ROLES)[number];

export const USER_ROLE_LABELS: Readonly<Record<UserRole, string>> = {
  owner: "管理者",
  accountant: "経理",
  viewer: "閲覧",
  employee: "従業員",
};

/** owner > accountant > viewer (23 §3.1). */
export const USER_ROLE_RANK: Readonly<Record<UserRole, number>> = {
  owner: 3,
  accountant: 2,
  viewer: 1,
  employee: 0,
};

/** True when `role` may do what needs `minimum`. */
export function roleAtLeast(role: UserRole, minimum: UserRole): boolean {
  if (minimum === "employee") return role !== "viewer";
  return USER_ROLE_RANK[role] >= USER_ROLE_RANK[minimum];
}

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && Object.hasOwn(USER_ROLE_RANK, value);
}

/** The refusals of 23 §3.1 (owner-facing). */
export const UNREGISTERED_USER_MESSAGE =
  "このアカウントは利用者に登録されていません。管理者に追加を頼んでください";
export const VIEWER_CANNOT_WRITE_MESSAGE =
  "閲覧の役割では保存できません。必要なら管理者に役割の変更を頼んでください";
export const EMPLOYEE_CANNOT_OPEN_MESSAGE =
  "この画面を開く権限がありません。本人の画面から操作してください";
export const OWNER_ONLY_MESSAGE =
  "この操作は管理者だけができます（締め・会社情報・会計期間・証憑の規程・銀行 API の接続・利用者）";

const LAST_OWNER_MESSAGE =
  "管理者がいなくなるため変えられません。先にほかの人を管理者にしてください";
const SELF_DEACTIVATE_MESSAGE = "自分は無効にできません。ほかの管理者に頼んでください";
const NO_OWNER_YET_MESSAGE =
  "まだ管理者がいません。先にいま使っているアカウントを管理者として登録してください";
const NOT_FOUND = "利用者が見つかりません。画面を読み込み直してください";
const DUPLICATE_MESSAGE = "このメールはすでに登録されています";
const DUPLICATE_INACTIVE_MESSAGE =
  "このメールはすでに登録されています。無効の一覧から有効にしてください";
const FIRST_OWNER_REASON = "最初の利用者を管理者として登録";

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

type UserOrganization = Pick<User, "employeeId" | "defaultSegmentId" | "managerId">;

export function canHandlePayroll(user: {
  role?: UserRole;
  payrollAccess?: boolean;
  payrollOnly?: boolean;
}): boolean {
  return (
    !user.payrollOnly &&
    (user.role === "owner" || (user.role === "accountant" && user.payrollAccess === true))
  );
}

export const CUSTOMER_ACCESS_MESSAGE = "顧客を扱う権限がありません。管理者に確認してください";

export function canHandleCustomers(user: {
  role?: UserRole;
  customerAccess?: boolean;
  payrollOnly?: boolean;
}): boolean {
  return (
    !user.payrollOnly &&
    (user.role === "owner" ||
      ((user.role === "accountant" || user.role === "employee") && user.customerAccess === true))
  );
}

export const DEAL_PROFIT_ACCESS_MESSAGE =
  "案件の収支を扱う権限がありません。管理者に確認してください";

export function canHandleDealProfit(user: Parameters<typeof canHandleCustomers>[0]) {
  return user.role !== "employee" && canHandleCustomers(user);
}

export const HOURS_ACCESS_MESSAGE = "全員の工数を見る権限がありません。管理者に確認してください";
export const canReviewHours = canHandleDealProfit;
export function canWriteHours(user: Parameters<typeof canHandleCustomers>[0]) {
  return (
    !user.payrollOnly &&
    (user.role === "owner" || user.role === "accountant" || user.role === "employee")
  );
}
export function canSetHourRate(
  user: Parameters<typeof canHandleCustomers>[0] & { payrollAccess?: boolean },
) {
  return canReviewHours(user) && canHandlePayroll(user);
}

export interface UserRecord extends UserOrganization {
  customerAccess: boolean;
  payrollAccess: boolean;
  id: string;
  /** Lower case; matched with the actor. */
  email: string;
  name: string | null;
  role: UserRole;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  acceptedAt: Date | null;
}

export const eligibleUser = (): Prisma.UserWhereInput => ({
  isActive: true,
  role: { not: "viewer" },
  OR: [
    { employee: null },
    {
      employee: {
        isActive: true,
        OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(todayInJapan()) } }],
      },
    },
  ],
});

/** The name, or the email when there is none (「利用者 <名前（なければメール）>」). */
export function userDisplayName(user: { name: string | null; email: string }): string {
  return user.name ?? user.email;
}

function toRecord(row: User): UserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    customerAccess: row.customerAccess === true,
    payrollAccess: row.payrollAccess === true,
    role: row.role,
    isActive: row.isActive,
    ...organizationOf(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    acceptedAt: row.acceptedAt,
  };
}

/** `before` / `after` of the audit log (23 §4). */
function auditSnapshot(row: User) {
  return {
    email: row.email,
    name: row.name,
    customerAccess: row.customerAccess === true,
    payrollAccess: row.payrollAccess === true,
    role: row.role,
    isActive: row.isActive,
    ...organizationOf(row),
    acceptedAt: row.acceptedAt,
  };
}

function organizationOf({
  employeeId,
  defaultSegmentId,
  managerId,
}: UserOrganization): UserOrganization {
  return { employeeId, defaultSegmentId, managerId };
}

/** 役割 (管理者 → 経理 → 閲覧), then the email. */
function compareUsers(a: UserRecord, b: UserRecord): number {
  const byRole = USER_ROLE_RANK[b.role] - USER_ROLE_RANK[a.role];
  if (byRole !== 0) return byRole;
  return a.email < b.email ? -1 : a.email > b.email ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Every user (inactive ones too), 管理者 → 経理 → 閲覧, then by email (23 §4). */
export async function listUsers(db: Db): Promise<UserRecord[]> {
  const rows = await db.user.findMany();
  return rows.map(toRecord).sort(compareUsers);
}

export interface UserCounts {
  active: number;
  inactive: number;
}

/** 「有効 n 人」 of the settings index. */
export async function countUsers(db: Db): Promise<UserCounts> {
  const active = await db.user.count({ where: { isActive: true } });
  const inactive = await db.user.count({ where: { isActive: false } });
  return { active, inactive };
}

/** Who the actor is (23 §2). */
export type UserAccess =
  /** An active row with the same email: its role. */
  | { state: "registered"; user: UserRecord; payrollOnly?: boolean }
  /** No row at all (a new book): treated as 管理者 until `registerFirstOwner`. */
  | { state: "first_owner" }
  /** Rows exist, none active for this email: refused. */
  | { state: "unregistered" };

interface AccessRow extends UserOrganization {
  hasUsers: boolean;
  acceptedAt: Date | null;
  payrollOnly: boolean | null;
  customerAccess: boolean | null;
  payrollAccess: boolean | null;
  id: string | null;
  email: string | null;
  name: string | null;
  role: UserRole | null;
  isActive: boolean | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

/**
 * Resolves the actor's email (trimmed, lower case) in one query: the proxy calls it on every
 * request. Reading never writes.
 */
export async function resolveUserAccess(db: Db, email: string): Promise<UserAccess> {
  const normalized = normalizeUserEmail(email);
  const [row] = await db.$queryRaw<AccessRow[]>`
    SELECT EXISTS (SELECT 1 FROM "app_user") AS "hasUsers",
           u."id", u."email", u."name", u."role"::text AS "role", u."customer_access" AS "customerAccess", u."payroll_access" AS "payrollAccess", u."is_active" AS "isActive",
           u."created_at" AS "createdAt", u."updated_at" AS "updatedAt",
           u."employee_id" AS "employeeId", u."default_segment_id" AS "defaultSegmentId",
           u."manager_id" AS "managerId", u."accepted_at" AS "acceptedAt",
           COALESCE(e."left_on" < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tokyo')::date, false) AS "payrollOnly"
    FROM (SELECT 1) AS "one"
    LEFT JOIN "app_user" AS u ON u."email" = ${normalized} AND u."is_active"
    LEFT JOIN "employee" AS e ON e."id" = u."employee_id"`;
  if (!row?.hasUsers) return { state: "first_owner" };
  if (
    row.id === null ||
    row.email === null ||
    row.role === null ||
    row.createdAt === null ||
    row.updatedAt === null
  ) {
    return { state: "unregistered" };
  }
  return {
    state: "registered",
    payrollOnly: row.payrollOnly === true,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      customerAccess: row.customerAccess === true,
      payrollAccess: row.payrollAccess === true,
      role: row.role,
      isActive: true,
      ...organizationOf(row),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      acceptedAt: row.acceptedAt,
    },
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

async function activeOwnerCount(tx: Tx): Promise<number> {
  return tx.user.count({ where: { role: "owner", isActive: true } });
}

async function requireUser(tx: Tx, id: string): Promise<User> {
  const row = await tx.user.findUnique({ where: { id } });
  if (!row) throw new SettingsError(NOT_FOUND);
  return row;
}

export interface RegisterFirstOwnerResult {
  user: UserRecord;
  /** True when this call made the row (and its `user.create`). */
  created: boolean;
}

/**
 * 最初の管理者 (23 §2): on a book without users, `email` becomes 管理者 (`user.create` with the
 * reason 「最初の利用者を管理者として登録」). Once there are users, the email's active row is returned,
 * or the write is refused as 未登録. Under the `users` lock, so two first writers never make two rows.
 * The email is the actor as it is (locally `NIHO_FINANCE_ACTOR`, not always an address).
 */
export async function registerFirstOwner(
  db: Db,
  email: string,
  options: ActorOptions & { firstOwner?: string },
): Promise<RegisterFirstOwnerResult> {
  const normalized = normalizeUserEmail(email);
  if (normalized === "") throw new SettingsError(UNREGISTERED_USER_MESSAGE);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "users");
    if ((await tx.user.count()) === 0) {
      if (options.firstOwner !== undefined && normalizeUserEmail(options.firstOwner) !== normalized)
        throw new SettingsError(UNREGISTERED_USER_MESSAGE);
      const row = await tx.user.create({
        data: { id: newId(), email: normalized, role: "owner", acceptedAt: new Date() },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "user.create",
        entity: "user",
        entityId: row.id,
        after: auditSnapshot(row),
        reason: FIRST_OWNER_REASON,
      });
      return { user: toRecord(row), created: true };
    }
    const existing = await tx.user.findUnique({ where: { email: normalized } });
    if (!existing?.isActive) throw new SettingsError(UNREGISTERED_USER_MESSAGE);
    return { user: toRecord(existing), created: false };
  });
}

/** Called under the users lock so simultaneous manager assignments cannot form a cycle. */
async function validateOrganization(tx: Tx, id: string, changes: Partial<UserOrganization>) {
  if (changes.employeeId) {
    const employee = await tx.employee.findFirst({
      where: { id: changes.employeeId, isActive: true },
      select: { user: { select: { id: true } } },
    });
    if (!employee || (employee.user && employee.user.id !== id)) {
      throw new SettingsError("有効で未紐づけの従業員を選んでください", { field: "employeeId" });
    }
  }
  if (changes.defaultSegmentId) {
    const segment = await tx.segment.findFirst({
      where: { id: changes.defaultSegmentId, isActive: true },
      select: { id: true },
    });
    if (!segment) {
      throw new SettingsError("有効なセグメントを選んでください", { field: "defaultSegmentId" });
    }
  }
  if (changes.managerId) {
    const users = await tx.user.findMany({ select: { id: true, managerId: true, isActive: true } });
    const byId = new Map(users.map((user) => [user.id, user]));
    if (!byId.get(changes.managerId)?.isActive) {
      throw new SettingsError("有効な利用者を選んでください", { field: "managerId" });
    }
    const seen = new Set([id]);
    for (let managerId: string | null = changes.managerId; managerId;) {
      if (seen.has(managerId)) {
        throw new SettingsError("承認者の指定が循環します。別の利用者を選んでください", {
          field: "managerId",
        });
      }
      seen.add(managerId);
      managerId = byId.get(managerId)?.managerId ?? null;
    }
  }
}

/**
 * 追加 (23 §4): the email is trimmed, lower-cased and checked; the name is optional (40 characters);
 * the role defaults to 閲覧. A registered email (active or not) is refused with its way back.
 */
export async function createUser(
  db: Db,
  input: UserCreateInput,
  options: ActorOptions,
): Promise<UserRecord> {
  const data = userCreateSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "users");
    const duplicate = await tx.user.findUnique({ where: { email: data.email } });
    if (duplicate) {
      throw new SettingsError(duplicate.isActive ? DUPLICATE_MESSAGE : DUPLICATE_INACTIVE_MESSAGE, {
        field: "email",
      });
    }
    // Never leave a book whose users have no 管理者 (the first one is registered first, §2).
    if (data.role !== "owner" && (await activeOwnerCount(tx)) === 0) {
      throw new SettingsError(NO_OWNER_YET_MESSAGE, { field: "role" });
    }
    if (data.role === "employee" && !data.employeeId) {
      throw new SettingsError("従業員台帳との紐づけが必要です", { field: "employeeId" });
    }
    const id = newId();
    await validateOrganization(tx, id, organizationOf(data));
    const row = await tx.user
      .create({
        data: {
          id,
          ...data,
          customerAccess:
            (data.role === "accountant" || data.role === "employee") && data.customerAccess,
          payrollAccess: data.role === "accountant" && data.payrollAccess,
        },
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new SettingsError(DUPLICATE_MESSAGE, { field: "email" });
        }
        throw error;
      });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "user.invite",
      entity: "user",
      entityId: row.id,
      after: auditSnapshot(row),
    });
    await queueNotification(tx, {
      recipientId: row.id,
      kind: "user_invited",
      eventKey: `user_invited:${row.id}`,
      resourceId: row.id,
    });
    return toRecord(row);
  });
}

/**
 * 名前 / 役割 of a row (23 §4). A save that changes nothing writes nothing. The last active 管理者
 * keeps the role; one's own role can change while another active 管理者 remains.
 */
export async function updateUser(
  db: Db,
  input: UserUpdateInput,
  options: ActorOptions,
): Promise<UserRecord> {
  const data = userUpdateSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "users");
    const current = await requireUser(tx, data.id);
    const role = data.role ?? current.role;
    const payrollAccess = role === "accountant" && (data.payrollAccess ?? current.payrollAccess);
    const customerAccess =
      (role === "accountant" || role === "employee") &&
      (data.customerAccess ?? current.customerAccess);
    const changes = {
      customerAccess: customerAccess === current.customerAccess ? undefined : customerAccess,
      payrollAccess: payrollAccess === current.payrollAccess ? undefined : payrollAccess,
      name: data.name === current.name ? undefined : data.name,
      role: data.role === current.role ? undefined : data.role,
      employeeId: data.employeeId === current.employeeId ? undefined : data.employeeId,
      defaultSegmentId:
        data.defaultSegmentId === current.defaultSegmentId ? undefined : data.defaultSegmentId,
      managerId: data.managerId === current.managerId ? undefined : data.managerId,
    };
    if (Object.values(changes).every((value) => value === undefined)) return toRecord(current);
    if (
      (changes.role ?? current.role) === "employee" &&
      (changes.employeeId === undefined ? current.employeeId : changes.employeeId) === null
    ) {
      throw new SettingsError("従業員台帳との紐づけが必要です", { field: "employeeId" });
    }
    await validateOrganization(tx, current.id, changes);
    if (current.isActive && current.role === "owner" && changes.role !== undefined) {
      if ((await activeOwnerCount(tx)) <= 1) {
        throw new SettingsError(LAST_OWNER_MESSAGE, { field: "role" });
      }
    }
    const row = await tx.user.update({ where: { id: current.id }, data: changes });
    if (changes.employeeId !== undefined && current.employeeId) {
      // The employee's email is this user's. Once unlinked, only the employee can show the change.
      await tx.employee.update({
        where: { id: current.employeeId },
        data: { updatedAt: new Date() },
      });
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "user.update",
      entity: "user",
      entityId: row.id,
      before: auditSnapshot(current),
      after: auditSnapshot(row),
    });
    return toRecord(row);
  });
}

const employeeLinkInput = z.object({
  id: idField("利用者"),
  employeeId: idField("従業員台帳").nullable(),
  expectedEmployeeId: idField("現在の従業員台帳").nullable(),
  confirmed: z.boolean().optional(),
});

/** A payroll record remains attributable to its employee after the account is unlinked. */
export function setUserEmployeeLink(db: Db, input: unknown, options: ActorOptions) {
  const { id, employeeId, expectedEmployeeId, confirmed } = employeeLinkInput.parse(input);
  return runInTransaction(db, async (tx) => {
    // Match the lock order used by onboarding and employee creation.
    await lockSettings(tx, "payroll");
    await lockSettings(tx, "users");
    const current = await requireUser(tx, id);
    if (current.role !== "owner" && current.role !== "accountant") {
      throw new SettingsError("管理者・経理の利用者を選んでください", { field: "employeeId" });
    }
    if (current.employeeId !== expectedEmployeeId) {
      throw new SettingsError("紐づけが変わりました。画面を読み込み直してください", {
        field: "employeeId",
      });
    }
    if (employeeId === current.employeeId) return "saved" as const;
    if (employeeId && (!current.isActive || current.employeeId)) {
      throw new SettingsError("有効で未紐づけの利用者を選んでください", { field: "employeeId" });
    }
    if (current.employeeId && !employeeId && !confirmed) {
      const match = { array_contains: [{ employeeId: current.employeeId }] };
      const [monthly, bonus] = await Promise.all([
        tx.payrollRun.findFirst({ where: { items: match }, select: { id: true } }),
        tx.payrollBonusRun.findFirst({ where: { items: match }, select: { id: true } }),
      ]);
      if (monthly || bonus) return "needs_confirmation" as const;
    }
    await updateUser(tx, { id, employeeId }, options);
    return "saved" as const;
  });
}

/**
 * 無効にする / 有効にする (23 §4): `user.deactivate` / `user.reactivate`. A deactivated user is
 * 未登録 from the next request. Nobody deactivates themselves (the actor's email) nor the last
 * active 管理者. Setting the state it already has writes nothing.
 */
export async function setUserActive(
  db: Db,
  input: UserActiveInput,
  options: ActorOptions,
): Promise<UserRecord> {
  const data = userActiveSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "users");
    const current = await requireUser(tx, data.id);
    if (current.isActive === data.isActive) return toRecord(current);
    if (!data.isActive) {
      if (current.role === "owner" && (await activeOwnerCount(tx)) <= 1) {
        throw new SettingsError(LAST_OWNER_MESSAGE);
      }
      if (normalizeUserEmail(options.actor) === current.email) {
        throw new SettingsError(SELF_DEACTIVATE_MESSAGE);
      }
    }
    const row = await tx.user.update({
      where: { id: current.id },
      data: { isActive: data.isActive },
    });
    if (!data.isActive) {
      await tx.signInSession.updateMany({
        where: { email: row.email, endedAt: null },
        data: { endedAt: new Date() },
      });
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: data.isActive ? "user.reactivate" : "user.deactivate",
      entity: "user",
      entityId: row.id,
      before: auditSnapshot(current),
      after: auditSnapshot(row),
    });
    return toRecord(row);
  });
}

/** Called after the first verified sign-in, once, even across concurrent requests. */
export async function acceptUserInvitation(db: Db, id: string, actor: string): Promise<void> {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "users");
    const user = await tx.user.findUnique({ where: { id } });
    if (!user?.isActive || user.acceptedAt !== null || user.email !== normalizeUserEmail(actor))
      return;
    const acceptedAt = new Date();
    await tx.user.update({ where: { id }, data: { acceptedAt } });
    await appendAuditLog(tx, {
      actor,
      action: "user.accept_invitation",
      entity: "user",
      entityId: id,
      after: { acceptedAt },
    });
  });
}
