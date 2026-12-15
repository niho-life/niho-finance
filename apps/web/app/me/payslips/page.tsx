import { listOwnPayrollDeliveries } from "@niho-finance/db";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { PayslipList } from "./payslip-list";
import { PayslipConsent } from "./consent";

export const metadata = { title: "給与明細" };

export default async function OwnPayslipsPage() {
  const user = await selfServiceIdentity("payroll");
  const data = user.employeeId ? await listOwnPayrollDeliveries(await db(), user.employeeId) : null;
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
          {data.rows.length > 0 ? (
            <div className="grid gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <PayslipList rows={data.rows} />
              <p className="hidden border-t border-border pt-4 text-sm text-muted md:block">
                明細 未選択
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted">公開された資料はまだありません</p>
          )}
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
