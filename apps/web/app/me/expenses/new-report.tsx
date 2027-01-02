import { bookOnlyPurchase } from "@niho-finance/ledger";
import {
  cardWallets,
  getCompanyFeatures,
  expenseClosedPeriods,
  getPreapprovalSettings,
  expenseReportLines,
  expenseDealOptions,
  type getExpenseReport,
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
import { automaticReadingEnabled } from "@/lib/reader/automatic";
import { notFound } from "next/navigation";

export async function NewExpenseReportForm({
  sheet = false,
  source = null,
  copy = null,
}: {
  sheet?: boolean;
  copy?: {
    title: string;
    lines: NonNullable<Awaited<ReturnType<typeof getExpenseReport>>>["lines"];
  } | null;
  source?: PreapprovalReference | null;
}) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const features = await getCompanyFeatures(prisma);
  if (!features.expenseRequests) notFound();
  const cardAvailable = !source && !copy && (await cardWallets(prisma)).length > 0;
  let cardOnly = false;
  if (user.employeeId) {
    const linkedEmployee = await prisma.employee.findUnique({
      where: { id: user.employeeId },
      select: { kind: true },
    });
    cardOnly = linkedEmployee?.kind === "officer";
    if (cardOnly && !cardAvailable) notFound();
  }
  const [items, settings, claimants, recent, approverId, lastReport] = await Promise.all([
    listExpenseItems(prisma),
    getPreapprovalSettings(prisma),
    user.role === "employee"
      ? Promise.resolve([])
      : prisma.user.findMany({
          where: { isActive: true },
          select: {
            id: true,
            name: true,
            email: true,
            employee: { select: { kind: true } },
          },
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
      deals={cardOnly ? null : await expenseDealOptions(prisma)}
      cardAvailable={cardAvailable}
      cardOnly={cardOnly}
      autoRead={automaticReadingEnabled()}
      copy={
        copy
          ? {
              title: copy.title,
              lines: expenseReportLines(copy.lines).map((line) => ({
                ...line,
                claimId: undefined,
                documentId: null,
                taxOverride: undefined,
              })),
            }
          : null
      }
      today={todayInJapan()}
      closedPeriods={await expenseClosedPeriods(prisma)}
      source={source}
      threshold={settings.enabled ? settings.threshold : null}
      recent={recent}
      preferredItemId={lastReport ? expenseReportLines(lastReport.lines).at(-1)?.itemId : undefined}
      showAccountingFields={user.role === "owner" || user.role === "accountant"}
      types={items.map(
        ({
          id,
          name,
          description,
          isActive,
          problem,
          transportDefault,
          unitPriceTenths,
          taxCategoryCode,
          account,
          bookOnlyReason,
        }) => ({
          id,
          name,
          description,
          available: isActive && !problem,
          transportDefault,
          unitPriceTenths,
          taxCategoryCode,
          accountCode: account.code,
          exception: bookOnlyReason ?? bookOnlyPurchase(taxCategoryCode)?.reason.key ?? null,
        }),
      )}
      claimants={(source ? [] : claimants)
        .filter(({ employee }) => employee?.kind !== "officer")
        .map(({ id, name, email }) => ({ id, name: name ?? email }))}
      claimantId={user.id}
      approvalContext={approvalContext}
      sheet={sheet}
    />
  );
}
