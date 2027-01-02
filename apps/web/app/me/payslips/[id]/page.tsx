import {
  listOwnPayrollDeliveries,
  loadOwnPayrollDelivery,
  markPayrollDeliverySeen,
} from "@niho-finance/db";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AttendanceSummary } from "@/app/(app)/payroll/_components/attendance-summary";
import { bonusPayslipData, payslipData } from "@/app/(app)/payroll/_lib/payslip-lines";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "@/app/me/header";
import { PageHeader } from "@/components/ui/page-header";
import { loadSelfServiceAccess } from "@/lib/self-service";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import type { PayslipData } from "@/lib/pdf/payslip";
import { PayslipConsent } from "../consent";
import { PayslipList } from "../payslip-list";

const back = { href: "/me/payslips", label: "給与明細" };

function Amounts({
  title,
  rows,
  total,
}: {
  title: string;
  rows: PayslipData["pay"];
  total: string;
}) {
  return (
    <section className="min-w-0 border-t border-border pt-3">
      <h2 className="mb-2 font-bold">{title}</h2>
      <dl className="divide-y divide-border">
        {[...rows, { label: "合計", amount: total }].map(({ label, amount }, index) => (
          <div
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2 py-2 text-sm"
          >
            <dt className="break-words">{label}</dt>
            <dd className="num whitespace-nowrap text-right">{amount} 円</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default async function OwnPayslipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await selfServiceIdentity("payroll");
  if (!user.employeeId) notFound();
  const { payrollReady } = await loadSelfServiceAccess(user.employeeId, user.payrollOnly === true);
  if (!payrollReady) return <p className="text-sm">給与の情報が未登録です</p>;
  const prisma = await db();
  const item = await loadOwnPayrollDelivery(prisma, user.employeeId, id);
  if (!item) notFound();
  if (item.state === "scheduled") {
    return (
      <>
        <SelfServiceHeader title="給与明細" back={back} />
        <p>まだ公開されていません</p>
      </>
    );
  }
  const request = await headers();
  if (request.get("next-router-prefetch") !== "1" && request.get("sec-purpose") !== "prefetch") {
    await markPayrollDeliverySeen(prisma, user.employeeId, id, { actor: user.email });
  }
  const deliveries = await listOwnPayrollDeliveries(prisma, user.employeeId);
  const { rows } = deliveries;
  const data =
    item.kind === "monthly"
      ? payslipData(item.slip)
      : item.kind === "bonus"
        ? bonusPayslipData(item.slip)
        : null;
  return (
    <>
      {user.role === "owner" || user.role === "accountant" ? (
        <SelfServiceHeader title="給与明細" back={back} />
      ) : (
        <>
          <div className="md:hidden">
            <PageHeader title="給与明細" back={back} />
          </div>
          <div className="hidden md:block">
            <PageHeader title="給与明細" />
          </div>
        </>
      )}
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="space-y-4">
          <div className="md:hidden">
            <PayslipList rows={rows} selected={id} />
          </div>
          <div className="hidden md:block">
            <PayslipList rows={rows} selected={id} />
          </div>
          {!user.payrollOnly && deliveries.withinWindow && deliveries.consentAt ? (
            <details className="text-sm text-muted">
              <summary className="mb-3 cursor-pointer">交付方法</summary>
              <p className="mb-3">電子交付への同意日 {formatDateTime(deliveries.consentAt)}</p>
              <PayslipConsent consent />
            </details>
          ) : null}
        </div>
        <article className="min-w-0 space-y-4">
          <header className="text-sm">
            <h2 className="font-bold">{item.row.title}</h2>
            {data ? <p className="mt-1 text-muted">支払日 {data.paymentDate}</p> : null}
          </header>
          {data ? (
            <>
              <div>
                <p className="text-sm font-bold text-muted">差引支給額</p>
                <p className="num mt-1 text-2xl font-bold">
                  {data.netPay} <span className="text-sm">円</span>
                </p>
              </div>
              <AttendanceSummary lines={data.attendance} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Amounts title="支給" rows={data.pay} total={data.grossPay} />
                <Amounts title="控除" rows={data.deductions} total={data.totalDeductions} />
              </div>
            </>
          ) : null}
          <ButtonLink href={`/me/payslips/${id}/pdf`}>PDF で保存</ButtonLink>
        </article>
      </div>
    </>
  );
}
