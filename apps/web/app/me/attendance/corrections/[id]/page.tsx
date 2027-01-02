import { expenseReportHistory, fromDbDate, getAttendanceCorrection } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import type { Workday } from "@niho-finance/payroll";
import { leaveLabels, shortDate, timeLabel } from "@/components/attendance/time";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "../../../header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { selfServiceIdentity } from "@/lib/authz";
import { redirect } from "next/navigation";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { Controls } from "./controls";

export const metadata = { title: "勤怠の修正申請" };
const statuses = {
  pending: "承認待ち",
  approved: "承認済み",
  returned: "差戻し",
  withdrawn: "取下げ済み",
};
const columns = { columns: "1fr 1fr 1fr", mobileColumns: "minmax(0,1fr) 1fr 1fr" };

function Comparison({
  before,
  after,
  date,
  unrecorded,
}: {
  before: Workday;
  after: Workday;
  date: CalendarDate;
  unrecorded: boolean;
}) {
  const time = (value: string | null) => timeLabel(value, date);
  const rows = [
    [
      "勤務",
      unrecorded ? "未記録" : before.start ? "勤務あり" : "勤務なし",
      after.start ? "勤務あり" : "勤務なし",
    ],
    ["出勤", time(before.start), time(after.start)],
    ["退勤", time(before.end), time(after.end)],
  ];
  if (before.leave || after.leave)
    rows.push([
      "休暇・欠勤",
      before.leave ? leaveLabels[before.leave] : "—",
      after.leave ? leaveLabels[after.leave] : "—",
    ]);
  for (let i = 0; i < Math.max(before.breaks.length, after.breaks.length); i++) {
    const rest = (day: Workday) => {
      const item = day.breaks[i];
      return item ? `${time(item.start)} – ${time(item.end)}` : "—";
    };
    rows.push([`休憩 ${i + 1}`, rest(before), rest(after)]);
  }
  return (
    <Table label="申請前後" className="mb-5 max-w-xl">
      <TableHead {...columns}>
        <Th>項目</Th>
        <Th>申請前</Th>
        <Th>申請後</Th>
      </TableHead>
      <TableRow {...columns} className="md:hidden text-muted">
        <Td>項目</Td>
        <Td>申請前</Td>
        <Td>申請後</Td>
      </TableRow>
      {rows.map(([label, oldValue, newValue]) => (
        <TableRow key={label} {...columns}>
          <Td>{label}</Td>
          <Td className={oldValue !== newValue ? "font-bold" : ""}>{oldValue}</Td>
          <Td className={oldValue !== newValue ? "font-bold" : ""}>{newValue}</Td>
        </TableRow>
      ))}
    </Table>
  );
}

export default async function CorrectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ from?: string }>;
}) {
  if (!(await loadCompanyFeatures()).attendance) redirect("/me");
  const actor = await selfServiceIdentity();
  const { id } = await params;
  const fromActions =
    (await searchParams)?.from === "actions" &&
    (actor.role === "owner" || actor.role === "accountant");
  const row = await getAttendanceCorrection(await db(), id, actor);
  const date = fromDbDate(row.workDate);
  const own = row.requestedBy === actor.id;
  const review = row.approverId === actor.id;
  const stale = row.currentRevision !== row.dayRevision;
  return (
    <>
      <SelfServiceHeader
        title="勤怠の修正申請"
        meta={statuses[row.status]}
        back={
          fromActions
            ? { href: "/actions?category=payment", label: "要対応" }
            : own
              ? { href: "/me/attendance", label: "勤怠" }
              : actor.role === "employee"
                ? { href: "/me/attendance", label: "勤怠" }
                : { href: "/actions", label: "要対応" }
        }
      />
      <dl className="mb-5 grid max-w-xl grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-muted">申請者</dt>
          <dd className="break-all">{row.employee.name}</dd>
        </div>
        <div>
          <dt className="text-muted">勤務日</dt>
          <dd>{shortDate(date, true)}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-muted">理由</dt>
          <dd className="whitespace-pre-wrap break-words">{row.reason}</dd>
        </div>
      </dl>
      <Comparison
        before={row.before}
        after={row.after}
        date={date}
        unrecorded={row.dayRevision === 0}
      />
      {own && row.editMonth && (
        <ButtonLink
          variant="primary"
          href={`/me/attendance?month=${row.editMonth}&edit=${date}#day-${date}`}
        >
          直して申請する
        </ButtonLink>
      )}
      {row.status === "pending" && (own || review) && (
        <Controls
          fromActions={fromActions}
          id={id}
          revision={row.revision}
          review={review}
          stale={stale}
        />
      )}
      <section className="mt-5 max-w-xl text-sm">
        <h2 className="font-bold">履歴</h2>
        <ul className="mt-2 grid gap-2">
          {expenseReportHistory(row.history).map(({ at, action, reason }, index) => (
            <li key={index} className="break-words">
              {formatDateTime(at)} · {action}
              {reason && ` · ${reason}`}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
