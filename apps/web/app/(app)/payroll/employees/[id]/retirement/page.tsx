import {
  fromDbDate,
  fromDbDateOrNull,
  listWallets,
  loadRetirement,
  todayInJapan,
} from "@niho-finance/db";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { actor } from "@/lib/actor";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";
import { PayrollHeader } from "../../../_components/payroll-header";
import { RetirementEditor } from "./form";

export default async function RetirementPage({
  params,
}: PageProps<"/payroll/employees/[id]/retirement">) {
  await requirePageRole("payroll");
  await authorize("payroll", { registerFirstOwner: false });
  const { id } = await params;
  const prisma = await db();
  const employee = await prisma.employee.findUnique({
    where: { payrollReady: true, id },
    select: { name: true, kind: true, hiredOn: true, leftOn: true },
  });
  if (!employee?.leftOn) notFound();
  const [payment, wallets, prior] = await Promise.all([
    loadRetirement(prisma, id, await actor(), "view"),
    listWallets(prisma),
    prisma.payrollRun.findFirst({
      orderBy: { payMonth: "desc" },
      select: { withholdingSpecialDue: true },
    }),
  ]);
  const title = employee.kind === "officer" ? "役員退職慰労金" : "退職手当";
  const leftOn = fromDbDate(employee.leftOn);
  return (
    <>
      <PayrollHeader
        section="employees"
        title={title}
        meta={employee.name}
        back={{ href: `/payroll/employees/${id}`, label: employee.name }}
        actions={
          payment ? (
            <ButtonLink size="sm" href={`/payroll/employees/${id}/retirement/pdf`}>
              源泉徴収票を保存
            </ButtonLink>
          ) : (
            <RetirementEditor
              id={id}
              hiredOn={fromDbDateOrNull(employee.hiredOn) ?? ""}
              leftOn={leftOn}
              wallets={wallets.filter((row) => row.isActive).map(({ id, name }) => ({ id, name }))}
              today={todayInJapan()}
              specialDue={prior?.withholdingSpecialDue ?? false}
            />
          )
        }
      />
      {payment ? (
        <dl className="grid gap-3 rounded-card border border-border p-4 text-sm sm:grid-cols-3">
          {(
            [
              ["支給日", fromDbDate(payment.row.paidOn)],
              ["支給額", formatYenDisplay(payment.row.amount)],
              ["源泉所得税", formatYenDisplay(payment.row.incomeTax)],
              ["住民税", formatYenDisplay(payment.row.municipalTax + payment.row.prefecturalTax)],
              [
                "差引支給",
                formatYenDisplay(
                  payment.row.amount -
                    payment.row.incomeTax -
                    payment.row.municipalTax -
                    payment.row.prefecturalTax,
                ),
              ],
              ["納入先", payment.details.municipality],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-muted">{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <EmptyState title="退職手当の支給はありません" />
      )}
    </>
  );
}
