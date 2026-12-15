import { listExpenseItems, recentExpenseTransport, todayInJapan } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { ReportEditor } from "../report-editor";

export default async function NewExpenseReport() {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const [items, claimants, recent] = await Promise.all([
    listExpenseItems(prisma),
    user.role === "employee"
      ? Promise.resolve([])
      : prisma.user.findMany({
          where: { isActive: true },
          select: { id: true, name: true, email: true },
          orderBy: { name: "asc" },
        }),
    recentExpenseTransport(prisma, user.id),
  ]);
  return (
    <>
      <PageHeader title="立替精算を申請" back={{ href: "/me/expenses", label: "申請" }} />
      <ReportEditor
        today={todayInJapan()}
        recent={recent}
        types={items.map(({ id, name, description, isActive, problem, transportDefault }) => ({
          id,
          name,
          description,
          available: isActive && !problem,
          transportDefault,
        }))}
        claimants={claimants.map(({ id, name, email }) => ({ id, name: name ?? email }))}
        claimantId={user.id}
      />
    </>
  );
}
