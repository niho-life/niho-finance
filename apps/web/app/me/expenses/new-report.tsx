import {
  expenseClosedPeriods,
  getPreapprovalSettings,
  expenseReportLines,
  listExpenseItems,
  recentExpenseTransport,
  resolveExpenseApprover,
  SettingsError,
  todayInJapan,
} from "@niho-finance/db";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import type { PreapprovalReference } from "../preapprovals/reference";
import { ReportEditor } from "./report-editor";

export async function NewExpenseReportForm({
  sheet = false,
  source = null,
}: {
  sheet?: boolean;
  source?: PreapprovalReference | null;
}) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const [items, settings, claimants, recent, approverId, lastReport] = await Promise.all([
    listExpenseItems(prisma),
    getPreapprovalSettings(prisma),
    user.role === "employee"
      ? Promise.resolve([])
      : prisma.user.findMany({
          where: { isActive: true },
          select: { id: true, name: true, email: true },
          orderBy: { name: "asc" },
        }),
    recentExpenseTransport(prisma, user.id),
    user.role === "employee"
      ? resolveExpenseApprover(prisma, user.id).catch((error: unknown) => {
          if (error instanceof SettingsError) return null;
          throw error;
        })
      : null,
    prisma.expenseReport.findFirst({
      where: { claimantId: user.id, status: { notIn: ["void", "rejected"] } },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { lines: true },
    }),
  ]);
  const approver = approverId
    ? await prisma.user.findUnique({ where: { id: approverId }, select: { name: true } })
    : null;
  const approvalContext = approver ? `承認者 ${approver.name ?? "設定済み"}` : "";
  return (
    <ReportEditor
      today={todayInJapan()}
      closedPeriods={await expenseClosedPeriods(prisma)}
      source={source}
      threshold={settings.enabled ? settings.threshold : null}
      recent={recent}
      preferredItemId={lastReport ? expenseReportLines(lastReport.lines).at(-1)?.itemId : undefined}
      showAccountingFields={user.role === "owner" || user.role === "accountant"}
      types={items.map(({ id, name, description, isActive, problem, transportDefault }) => ({
        id,
        name,
        description,
        available: isActive && !problem,
        transportDefault,
      }))}
      claimants={(source ? [] : claimants).map(({ id, name, email }) => ({
        id,
        name: name ?? email,
      }))}
      claimantId={user.id}
      approvalContext={approvalContext}
      sheet={sheet}
    />
  );
}
