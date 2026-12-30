"use client";

import { displayDate, type CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import { useState } from "react";
import { InactiveToggle } from "@/components/settings/inline";
import { Button, ButtonLink } from "@/components/ui/button";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { WORKER_KIND_LABELS } from "../_lib/labels";
import { PayrollHeader } from "../_components/payroll-header";
import {
  EmployeeSheet,
  type EmployeeRow,
  type GradeTool,
  type LinkableUser,
} from "./employee-sheet";

type WorkerKind = EmployeeRow["kind"];
export type ListRow = Pick<
  EmployeeRow,
  "id" | "name" | "kind" | "hiredOn" | "isActive" | "leftOn" | "payType" | "unitPay"
> & { segment: string };

const columns = (showSegments: boolean) => ({
  columns: showSegments
    ? "minmax(0,1.3fr) minmax(0,1fr) minmax(0,0.8fr) minmax(0,0.8fr)"
    : "minmax(0,1.3fr) minmax(0,0.8fr) minmax(0,0.8fr)",
  mobileColumns: "minmax(0,1fr)",
});

export function EmployeesTable({
  showSegments,
  employees,
  pendingRequests,
  gradeTool,
  linkableUsers,
  startAdding,
}: {
  showSegments: boolean;
  employees: ListRow[];
  pendingRequests: { id: string; name: string; workerKind: WorkerKind; hiredOn: CalendarDate }[];
  gradeTool: GradeTool;
  linkableUsers: LinkableUser[] | null;
  /** Open the add sheet at once (「従業員を追加」 of 給与). */
  startAdding: boolean;
}) {
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState(startAdding);
  const [filter, setFilter] = useState<"all" | WorkerKind>("all");
  const matches = (kind: WorkerKind) => filter === "all" || filter === kind;
  const shown = employees.filter(
    ({ kind, isActive }) => matches(kind) && (isActive || showInactive),
  );
  const pending = pendingRequests.filter(({ workerKind }) => matches(workerKind));
  const inactiveCount = employees.filter((employee) => !employee.isActive).length;

  const tableColumns = columns(showSegments);

  return (
    <>
      <PayrollHeader
        title="給与"
        section="employees"
        actions={
          <ButtonLink
            href="/payroll/employees/onboarding?request=1"
            variant="primary"
            size="sm"
            className="min-h-11"
          >
            入社の依頼
          </ButtonLink>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="従業員の絞り込み">
          {(
            [
              ["all", "すべて"],
              ["officer", "役員"],
              ["employee", "従業員"],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              variant={filter === key ? "primary" : "secondary"}
              size="sm"
              aria-pressed={filter === key}
              className="min-h-11 rounded-full"
              onClick={() => setFilter(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ButtonLink
            href="/payroll/employees/onboarding"
            variant="ghost"
            size="sm"
            className="min-h-11"
          >
            入社・退社の手続き
          </ButtonLink>
          <Button size="sm" className="min-h-11" onClick={() => setEditing(true)}>
            従業員を追加
          </Button>
        </div>
      </div>
      {shown.length > 0 || pending.length > 0 ? (
        <Table label="従業員">
          <TableHead {...tableColumns}>
            <Th>名前</Th>
            {showSegments ? <Th sm="hide">セグメント</Th> : null}
            <Th sm="hide">区分</Th>
            <Th sm="hide">入社・就任日</Th>
          </TableHead>
          {shown.map((employee) => (
            <TableRow key={employee.id} {...tableColumns} muted={!employee.isActive}>
              <Td className="min-w-0 break-words font-bold">
                <Link
                  href={`/payroll/employees/${employee.id}`}
                  className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
                >
                  {employee.name}
                </Link>
                {employee.payType !== "monthly" && (
                  <span className="block text-xs font-normal text-muted">
                    {employee.payType === "hourly" ? "時給" : "日給"} {employee.unitPay} 円
                  </span>
                )}
                {employee.leftOn || !employee.isActive ? (
                  <span className="block text-xs font-normal text-muted">
                    {employee.leftOn
                      ? `${displayDate(employee.leftOn)} ${employee.kind === "officer" ? "退任" : "退職"}`
                      : "無効"}
                  </span>
                ) : null}
                <span className="block text-xs font-normal text-muted md:hidden">
                  {[
                    WORKER_KIND_LABELS[employee.kind],
                    showSegments ? employee.segment : "",
                    employee.hiredOn && displayDate(employee.hiredOn),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </Td>
              {showSegments ? (
                <Td sm="hide" className="break-words text-sm">
                  {employee.segment || "—"}
                </Td>
              ) : null}
              <Td sm="hide" className="text-sm">
                {WORKER_KIND_LABELS[employee.kind]}
              </Td>
              <Td sm="hide" className="num text-sm">
                {employee.hiredOn ? displayDate(employee.hiredOn) : "—"}
              </Td>
            </TableRow>
          ))}
          {pending.map(({ id, name, workerKind, hiredOn }) => (
            <TableRow key={id} {...tableColumns}>
              <Td className="min-w-0 break-words font-bold">
                <Link
                  href={`/payroll/employees/onboarding?id=${id}`}
                  className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
                >
                  {name}
                </Link>
                <span className="block text-xs font-normal text-muted">入社の手続き中</span>
              </Td>
              {showSegments ? <Td sm="hide">—</Td> : null}
              <Td sm="hide" className="text-sm">
                {WORKER_KIND_LABELS[workerKind]}
              </Td>
              <Td sm="hide" className="num text-sm">
                {displayDate(hiredOn)}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted">
          {filter === "all" ? "従業員がいません" : "この区分の従業員がいません"}
        </p>
      )}
      <InactiveToggle
        count={inactiveCount}
        open={showInactive}
        onToggle={() => setShowInactive(!showInactive)}
      />
      {editing ? (
        <EmployeeSheet
          employee={null}
          firstPerson={employees.length === 0}
          gradeTool={gradeTool}
          linkableUsers={linkableUsers}
          onSaved={() => setEditing(false)}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}
