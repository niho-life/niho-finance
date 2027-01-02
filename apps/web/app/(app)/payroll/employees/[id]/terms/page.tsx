import {
  LABOR_NOTICE_FIELDS,
  fromDbDateOrNull,
  listLaborNotices,
  loadLaborNotice,
  todayInJapan,
} from "@niho-finance/db";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Th, Td } from "@/components/ui/table";
import { actor } from "@/lib/actor";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { PayrollHeader } from "../../../_components/payroll-header";
import { NoticeEditor } from "./editor";

const columns = { columns: "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) auto" };

export default async function TermsPage({ params }: PageProps<"/payroll/employees/[id]/terms">) {
  await requirePageRole("payroll");
  await authorize("payroll", { registerFirstOwner: false });
  const { id } = await params;
  const prisma = await db();
  const employee = await prisma.employee.findFirst({
    where: { payrollReady: true, id, kind: "employee" },
    select: { name: true, hiredOn: true },
  });
  if (!employee) notFound();
  const rows = await listLaborNotices(prisma, id);
  const latest = rows[0]
    ? await loadLaborNotice(prisma, id, rows[0].id, await actor(), "view")
    : null;
  return (
    <>
      <PayrollHeader
        section="employees"
        title="労働条件通知書"
        meta={employee.name}
        back={{ href: `/payroll/employees/${id}`, label: employee.name }}
        actions={
          <NoticeEditor
            id={id}
            version={latest?.version ?? 0}
            prior={
              latest?.terms ?? { startsOn: fromDbDateOrNull(employee.hiredOn) ?? todayInJapan() }
            }
            fields={Object.entries(LABOR_NOTICE_FIELDS).map(([name, label]) => ({
              name: name as keyof typeof LABOR_NOTICE_FIELDS,
              label,
              required: true,
            }))}
          />
        }
      />
      {latest?.terms.endsOn ? (
        <p className="mb-3 text-sm">契約終了日 {latest.terms.endsOn}</p>
      ) : null}
      {rows.length ? (
        <Table label="労働条件通知書の発行履歴">
          <TableHead {...columns}>
            <Th>版</Th>
            <Th>発行日時</Th>
            <Th>交付方法</Th>
            <Th>操作</Th>
          </TableHead>
          {rows.map((row) => (
            <TableRow key={row.id} {...columns}>
              <Td sm="full">第 {row.version} 版</Td>
              <Td label="発行日時">{formatDateTime(row.issuedAt)}</Td>
              <Td label="交付方法">{row.consentAt ? "電子交付" : "紙交付"}</Td>
              <Td>
                <ButtonLink size="sm" href={`/payroll/employees/${id}/terms/${row.id}`}>
                  PDF で保存
                </ButtonLink>
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <EmptyState title="発行した通知書がありません" />
      )}
    </>
  );
}
