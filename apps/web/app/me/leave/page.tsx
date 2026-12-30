import { loadOwnLeave, listPendingLeaveRequests } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { Metrics } from "@/components/attendance/summary";
import { shortDate } from "@/components/attendance/time";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { balanceMetrics } from "@/app/(app)/leave/summary";
import { SelfServiceHeader } from "../header";
import { LeaveForm } from "./form";
import { Requests } from "./requests";

export const metadata = { title: "休暇" };
export default async function LeavePage() {
  if (!(await loadCompanyFeatures()).paidLeave) redirect("/me");
  const actor = await selfServiceIdentity();
  const prisma = await db();
  const [own, waiting] = await Promise.all([
    actor.employeeId ? loadOwnLeave(prisma, actor, actor.employeeId) : null,
    listPendingLeaveRequests(prisma, actor.id),
  ]);
  const columns = { columns: "minmax(0,1fr) auto" };
  return (
    <div className="max-w-2xl">
      <SelfServiceHeader
        title="休暇"
        actions={
          own && (
            <LeaveForm
              key={own.requests.length}
              limit={own.limit}
              hourly={own.hourlyLeaveEnabled}
              attendance={own.attendanceEnabled}
              types={own.specialTypes}
              holidays={own.holidays}
            />
          )
        }
      />
      <div className="grid min-w-0 gap-5">
        {own && <Metrics wide values={balanceMetrics(own)} />}
        <Requests rows={waiting} />
        {own && (
          <>
            <Requests rows={own.requests} own />
            {["予定", "取得"].map((title) => {
              const rows = own.uses.filter((u) =>
                title === "予定" ? u.date > own.today : u.date <= own.today,
              );
              if (!rows.length) return null;
              return (
                <section key={title} className="grid gap-2">
                  <h2 className="font-bold">{title}</h2>
                  <Table label={title}>
                    <TableHead {...columns}>
                      <Th>日付</Th>
                      <Th>日数</Th>
                    </TableHead>
                    {rows.map((u) => (
                      <TableRow key={u.date} {...columns} className="min-h-11">
                        <Td>
                          {u.date.slice(0, 4)}年 {shortDate(u.date, true)}
                        </Td>
                        <Td>
                          {u.minutes ? u.minutes / 60 + " 時間" : u.days === 1 ? "1 日" : "半日"}
                        </Td>
                      </TableRow>
                    ))}
                  </Table>
                </section>
              );
            })}
          </>
        )}
        {!own && !waiting.length && (
          <p className="text-sm text-muted">承認待ちの申請はありません</p>
        )}
      </div>
    </div>
  );
}
