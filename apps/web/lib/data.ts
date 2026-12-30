import {
  getCompany,
  getCompanyFeatures,
  countNotificationFailures,
  getPrismaClient,
  listPendingCorrections,
  listPendingLeaveRequests,
  recordsAttendanceToday,
  getSetupProgress,
  loadActionCenter,
  loadCurrentFiscalYear,
  todayInJapan,
  type PrismaClient,
} from "@niho-finance/db";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { currentUser, payrollVisibility } from "./authz";
import { timestampConfig } from "./timestamp/config";

/**
 * Server-side reads for pages and layouts. Everything here renders per request: the book changes
 * with every write, and nothing may be read from the database at build time.
 */
export async function db(): Promise<PrismaClient> {
  await connection();
  return getPrismaClient();
}

export const loadCompanyFeatures = cache(async () => getCompanyFeatures(await db()));

export const hasSelfServiceYearEndRequest = cache(async (employeeId: string | null | undefined) =>
  employeeId
    ? Boolean(
        await (
          await db()
        ).yearEndSubmission.findFirst({
          where: { employeeId },
          select: { id: true },
        }),
      )
    : false,
);

/** What the person's own screens offer: their account, their documents and 使う機能 (10 §4.9). */
export const loadSelfServiceAccess = cache(
  async (employeeId: string | null | undefined, payrollOnly: boolean) => {
    const [features, hasYearEndRequest] = await Promise.all([
      loadCompanyFeatures(),
      payrollOnly ? false : hasSelfServiceYearEndRequest(employeeId),
    ]);
    // Payslips already published stay readable after 給与 is turned off.
    const payslips =
      features.payroll ||
      payrollOnly ||
      (Boolean(employeeId) &&
        (await (
          await db()
        ).payrollDelivery.findFirst({
          where: { employeeId: employeeId!, electronic: true, revokedAt: null },
          select: { id: true },
        })) !== null);
    return {
      payrollOnly,
      hasEmployee: Boolean(employeeId),
      paidLeave:
        features.paidLeave && !payrollOnly && (!!employeeId || (await hasLeaveApprovals())),
      attendance:
        features.attendance &&
        !payrollOnly &&
        ((!!employeeId && (await recordsAttendanceToday(await db(), employeeId))) ||
          (await hasAttendanceApprovals())),
      hasYearEndRequest,
      expenseRequests: features.expenseRequests,
      payslips,
    };
  },
);

/** 勤怠の修正の承認を待たせている人には、記録の対象外でも勤怠の入口を出す。 */
const hasAttendanceApprovals = cache(async () => {
  const user = await currentUser();
  return (
    user.state === "registered" &&
    !!user.id &&
    (await listPendingCorrections(await db(), user.id)).length > 0
  );
});

const hasLeaveApprovals = cache(async () => {
  const user = await currentUser();
  return (
    user.state === "registered" &&
    !!user.id &&
    (await listPendingLeaveRequests(await db(), user.id)).length > 0
  );
});

export const loadSetupProgress = cache(async () => getSetupProgress(await db()));

/** A request shares one action collection across the shell, home and action center. */
export const loadActions = cache(async (today: ReturnType<typeof todayInJapan>) => {
  const prisma = await db();
  const user = await currentUser();
  return loadActionCenter(prisma, today, {
    ...(await payrollVisibility()),
    ...(user.state === "registered" ? { commentRole: user.role } : {}),
    expenseApprovalActorId: user.state === "registered" ? user.id : undefined,
    showExpenseReportsToPay:
      user.state !== "unregistered" && (user.role === "owner" || user.role === "accountant"),
    notificationFailures:
      user.state === "registered" && user.role === "owner"
        ? await countNotificationFailures(prisma)
        : 0,
    timestamp: timestampConfig(),
  });
});

/** The app needs the setup's steps 1–3 (事業所・会計期間・勘定科目); otherwise the wizard opens. */
export async function requireSetupReady(): Promise<void> {
  const progress = await loadSetupProgress();
  if (!progress.ready) redirect("/setup");
}

export interface ShellContext {
  today: ReturnType<typeof todayInJapan>;
  companyName: string | null;
  /** 第 n 期 of today. */
  fiscalYearNo: number | null;
}

export const loadShell = cache(async (): Promise<ShellContext> => {
  const prisma = await db();
  const today = todayInJapan();
  const company = await getCompany(prisma);
  const fiscalYear = await loadCurrentFiscalYear(prisma, today);
  return { today, companyName: company?.name ?? null, fiscalYearNo: fiscalYear?.no ?? null };
});
