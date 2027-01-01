import { listOwnPayrollDeliveries } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { loadSelfServiceAccess } from "@/lib/self-service";
import { formatDateTime } from "@/lib/format";
import { PayslipConsent } from "./consent";

export const metadata = { title: "給与明細" };

export default async function OwnPayslipsPage() {
  const user = await selfServiceIdentity("payroll");
  const { payrollReady } = await loadSelfServiceAccess(user.employeeId, user.payrollOnly === true);
  if (!payrollReady) return <p className="text-sm">給与の情報が未登録です</p>;
  const data = user.employeeId ? await listOwnPayrollDeliveries(await db(), user.employeeId) : null;
  if (data?.withinWindow && data.consentAt && data.rows[0])
    redirect(`/me/payslips/${data.rows[0].id}`);
  return (
    <>
      <SelfServiceHeader
        title="給与明細"
        actions={
          <ButtonLink size="sm" href="/me/payslips/terms">
            労働条件通知書
          </ButtonLink>
        }
      />
      {!data || !data.withinWindow || (user.payrollOnly && !data.consentAt) ? (
        <p className="text-sm">電子交付で受け取れる資料はありません</p>
      ) : !data.consentAt ? (
        <PayslipConsent consent={false} />
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-muted">公開された資料はまだありません</p>
          {!user.payrollOnly ? (
            <details className="text-sm text-muted">
              <summary className="mb-3 cursor-pointer">交付方法</summary>
              <p className="mb-3">電子交付への同意日 {formatDateTime(data.consentAt)}</p>
              <PayslipConsent consent />
            </details>
          ) : null}
        </div>
      )}
    </>
  );
}
