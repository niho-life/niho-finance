import { listLaborNotices } from "@niho-finance/db";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { NoticeConsent } from "./consent";

export default async function OwnTermsPage() {
  const user = await selfServiceIdentity("payroll");
  const prisma = await db();
  const employee = user.employeeId
    ? await prisma.employee.findUnique({
        where: { payrollReady: true, id: user.employeeId },
        select: { id: true, kind: true, laborNoticeConsentAt: true },
      })
    : null;
  const rows = employee ? await listLaborNotices(prisma, employee.id, true) : [];
  return (
    <>
      <PageHeader title="労働条件通知書" />
      {rows.length ? (
        <ul className="mb-5 divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span>
                第 {row.version} 版{" "}
                <span className="text-sm text-muted">{formatDateTime(row.issuedAt)}</span>
              </span>
              <ButtonLink size="sm" href={`/me/payslips/terms/${row.id}`}>
                PDF で保存
              </ButtonLink>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-muted">電子交付された通知書はありません</p>
      )}
      {!user.payrollOnly && employee?.kind === "employee" ? (
        <NoticeConsent consent={Boolean(employee.laborNoticeConsentAt)} />
      ) : null}
    </>
  );
}
