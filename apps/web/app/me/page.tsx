import { redirect } from "next/navigation";
import { SELF_SERVICE_ITEMS } from "@/components/app-shell/nav-items";
import { selfServiceIdentity } from "@/lib/authz";

export default async function SelfServiceHome() {
  const user = await selfServiceIdentity("payroll");
  const entry = SELF_SERVICE_ITEMS.find(
    ({ href, enabled }) => enabled && (!user.payrollOnly || href === "/me/payslips"),
  );
  if (entry) redirect(entry.href);
  return <p className="text-sm text-muted">公開済みの給与資料はありません。</p>;
}
