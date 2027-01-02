import { absenceRevisionReminder, fromDbDate, listEmployeeAbsences } from "@niho-finance/db";
import { displayDate } from "@niho-finance/ledger";
import { ABSENCE_LABELS } from "@niho-finance/payroll";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { requirePageRole, authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { PayrollHeader } from "../../../_components/payroll-header";
import { AbsenceEditor } from "./form";

const columns = { columns: "minmax(0, 1fr) minmax(0, 1.5fr) auto" };

export default async function EmployeeLeavePage({
  params,
}: PageProps<"/payroll/employees/[id]/leave">) {
  await requirePageRole("payroll");
  await authorize("payroll", { registerFirstOwner: false });
  const { id } = await params;
  const prisma = await db();
  const employee = await prisma.employee.findUnique({
    where: { payrollReady: true, id },
    select: { name: true, kind: true },
  });
  if (!employee) notFound();
  const absences = await listEmployeeAbsences(prisma, id);
  const deadlines = await Promise.all(
    absences.map(({ id }) => absenceRevisionReminder(prisma, id)),
  );
  const maternityOnly = employee.kind === "officer";
  return (
    <>
      <PayrollHeader
        section="employees"
        title="休業"
        meta={employee.name}
        back={{ href: `/payroll/employees/${id}`, label: employee.name }}
        actions={
          absences.length ? (
            <AbsenceEditor employeeId={id} maternityOnly={maternityOnly} />
          ) : undefined
        }
      />
      {absences.length ? (
        <Table label="休業">
          <TableHead {...columns}>
            <Th>種類</Th>
            <Th>期間</Th>
            <Th>操作</Th>
          </TableHead>
          {absences.map((absence, index) => (
            <TableRow key={absence.id} {...columns}>
              <Td sm="full">{ABSENCE_LABELS[absence.kind]}</Td>
              <Td className="num">
                {displayDate(absence.from)} – {displayDate(absence.through)}
                {absence.endedOn ? "" : "（予定）"}
              </Td>
              <Td>
                <AbsenceEditor
                  employeeId={id}
                  absence={absence}
                  maternityOnly={maternityOnly}
                  {...(deadlines[index]
                    ? { revisionDueOn: fromDbDate(deadlines[index].dueDate) }
                    : {})}
                />
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <EmptyState
          title="休業の記録がありません"
          action={<AbsenceEditor employeeId={id} maternityOnly={maternityOnly} />}
        />
      )}
    </>
  );
}
