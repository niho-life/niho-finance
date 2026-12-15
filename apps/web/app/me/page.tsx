import { redirect } from "next/navigation";
import { SELF_SERVICE_ITEMS } from "@/components/app-shell/nav-items";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";

export default async function SelfServiceHome() {
  const user = await selfServiceIdentity("payroll");
  if (!user.payrollOnly) {
    const onboarding = await (
      await db()
    ).employeeOnboarding.findUnique({
      where: { userId: user.id },
      select: { status: true },
    });
    if (onboarding && onboarding.status !== "submitted" && onboarding.status !== "imported")
      redirect("/me/onboarding");
  }
  const entry = SELF_SERVICE_ITEMS.find(
    ({ href, enabled }) => enabled && (!user.payrollOnly || href === "/me/payslips"),
  );
  if (entry) redirect(entry.href);
  return <p className="text-sm text-muted">公開済みの給与資料はありません</p>;
}
