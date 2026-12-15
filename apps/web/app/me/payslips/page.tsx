import { listOwnPayrollDeliveries } from "@niho-finance/db";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { PayslipConsent } from "./consent";

export const metadata = { title: "給与明細" };

export default async function OwnPayslipsPage() {
  const user = await selfServiceIdentity("payroll");
  const data = user.employeeId ? await listOwnPayrollDeliveries(await db(), user.employeeId) : null;
  return (
    <>
      <PageHeader title="給与明細" />
      {!data || !data.withinWindow || (user.payrollOnly && !data.consentAt) ? (
        <p className="text-sm">
          明細や源泉徴収票の受け取りについては、経理にお問い合わせください。
        </p>
      ) : !data.consentAt ? (
        <PayslipConsent consent={false} />
      ) : (
        <div className="space-y-5">
          {data.rows.length > 0 ? (
            <ul className="divide-y divide-border rounded-card border border-border bg-surface">
              {data.rows.map(({ id, title, availableAt, seenAt }) => (
                <li key={id}>
                  <Link
                    href={`/me/payslips/${id}`}
                    prefetch={false}
                    className="block space-y-1 px-4 py-3 hover:bg-surface-2"
                  >
                    <p className="font-bold">{title}</p>
                    <p className="text-sm text-muted">
                      {formatDateTime(availableAt)} 公開{seenAt ? "" : " · 未読"}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">公開された資料はまだありません。</p>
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
