import { fromDbDate, type listPendingLeaveRequests } from "@niho-finance/db";
import Link from "next/link";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { shortDate } from "@/components/attendance/time";
import { formatPeriod } from "@/lib/format";

type Row = Awaited<ReturnType<typeof listPendingLeaveRequests>>[number];
export function period(row: Pick<Row, "startsOn" | "endsOn" | "workOn" | "dates">) {
  const { workOn } = row;
  if (workOn)
    return row.dates
      .map((d) => shortDate(fromDbDate(d), true) + (+d === +workOn ? " 勤務" : " 休み"))
      .join("\n");
  const from = fromDbDate(row.startsOn),
    to = fromDbDate(row.endsOn);
  return from === to ? shortDate(from, true) : formatPeriod(from, to);
}
export function description(
  row: Pick<Row, "kind" | "specialLeaveType" | "unit" | "dates" | "minutes">,
) {
  if (row.kind === "swap") return "振替";
  if (row.kind === "compensatory") return "代休・1 日";
  const type = row.specialLeaveType;
  const name = type ? type.name + (type.paid ? "" : "（無給）") : "有給休暇";
  return (
    name +
    "・" +
    (row.minutes
      ? row.minutes / 60 + " 時間"
      : row.dates.length * (row.unit === "half" ? 0.5 : 1) + " 日")
  );
}
export const status = {
  pending: "承認待ち",
  approved: "承認済み",
  withdrawn: "取下げ済み",
  returned: "差戻し",
  cancelled: "取消済み",
};
export function Requests({
  rows,
  own = false,
}: {
  rows: (Row | Omit<Row, "employee">)[];
  own?: boolean;
}) {
  if (!rows.length) return null;
  const columns = {
    columns: "minmax(0,2fr) minmax(0,1fr) auto",
    mobileColumns: "minmax(0,1fr) auto",
  };
  const title = own ? "申請履歴" : "承認待ち";
  return (
    <section className="grid min-w-0 gap-2">
      <h2 className="font-bold">
        {title} {rows.length} 件
      </h2>
      <Table label={title}>
        <TableHead {...columns}>
          <Th>{own ? "期間" : "申請者"}</Th>
          <Th>種類</Th>
          <Th>状態</Th>
        </TableHead>
        {rows.map((row) => (
          <TableRow key={row.id} {...columns} className="relative min-h-11 hover:bg-surface-2">
            <Td>
              <Link
                href={"/me/leave/" + row.id}
                className="block whitespace-pre-line break-words font-bold after:absolute after:inset-0"
              >
                {!own && "employee" in row ? row.employee.name : period(row)}
              </Link>
              {!own && (
                <span className="whitespace-pre-line text-xs text-muted">{period(row)}</span>
              )}
            </Td>
            <Td className="break-all max-md:col-span-2 max-md:row-start-2">
              {row.cancelOf && "取消申請・"}
              {description(row)}
            </Td>
            <Td>{status[row.status]}</Td>
          </TableRow>
        ))}
      </Table>
    </section>
  );
}
