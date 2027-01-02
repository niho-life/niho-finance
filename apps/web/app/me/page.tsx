import { features } from "@/features";
import { redirect } from "next/navigation";
import { selfServiceItems } from "@/components/app-shell/nav-items";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { loadSelfServiceAccess } from "@/lib/self-service";

export default async function SelfServiceHome() {
  const user = await selfServiceIdentity("payroll");
  if (!user.payrollOnly && features.some((feature) => feature.payrollNotices)) {
    const onboarding = await (
      await db()
    ).employeeOnboarding.findUnique({
      where: { userId: user.id },
      select: { status: true },
    });
    if (onboarding && onboarding.status !== "submitted" && onboarding.status !== "imported")
      redirect("/me/onboarding");
  }
  const [entry] = selfServiceItems(
    await loadSelfServiceAccess(user.employeeId, user.payrollOnly === true),
  );
  if (entry) redirect(entry.href);
  return <p className="text-sm text-muted">公開済みの給与資料はありません</p>;
}
