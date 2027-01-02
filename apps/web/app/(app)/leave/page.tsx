import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { WorkforceHeader } from "@/components/attendance/workforce-header";
import { leaveAmount } from "@niho-finance/payroll";
import { leaveData } from "./data";
import { Batch } from "./batch";
import { Opening } from "./opening";
import { ExportButton } from "./export-button";
import { LeaveSettings } from "./settings";
import { balanceMetrics, progress, nextGrant } from "./summary";

export const metadata = { title: "有給休暇" };
const columns = {
  columns: "minmax(0,1.5fr) minmax(0,0.7fr) minmax(0,1fr) repeat(2,minmax(0,1.5fr))",
  mobileColumns: "minmax(0,1fr) auto",
};

export default async function LeavePage({
  searchParams,
}: {
  searchParams: Promise<{ grant?: string }>;
}) {
  const [data, query] = await Promise.all([leaveData(), searchParams]);
  const active = data.rows.filter((row) => row.active);
  const waiting = active.filter((row) => row.due);
  const opening = active.filter((row) => !row.grants.length);
  const empty = !data.rows.some((row) => row.grants.length);
  const rows = data.rows.filter(
    (row) => row.active || row.grants.length || row.history.length || row.otherLeaves?.length,
  );
  return (
    <>
      <WorkforceHeader
        title="有給休暇"
        section="leave"
        actions={
          <>
            {data.pending > 0 && (
              <ButtonLink href="/leave/requests">承認待ち {data.pending} 件</ButtonLink>
            )}
            {waiting.length > 0 && (
              <Batch
                key={query.grant}
                people={waiting}
                primary={!empty}
                initialOpen={query.grant === "1"}
              />
            )}
            {opening.length > 0 && <Opening people={opening} today={data.today} primary={empty} />}
            {rows.length > 0 && <ExportButton data={data} />}
            <LeaveSettings data={data} />
          </>
        }
      />
      {!active.length && <EmptyState title="在籍中の従業員がいません" />}
      {rows.length > 0 && (
        <Table label="有給休暇">
          <TableHead {...columns}>
            <Th>従業員</Th>
            <Th align="right">残日数</Th>
            <Th align="right">90 日以内に期限</Th>
            <Th>年 5 日</Th>
            <Th>次の付与</Th>
          </TableHead>
          {rows.map((row) => {
            const metrics = new Map(balanceMetrics(row));
            const shortage = row.shortages.reduce((sum, s) => sum + s.days, 0);
            const minutes = row.shortages.reduce((sum, s) => sum + (s.minutes ?? 0), 0);
            return (
              <TableRow
                key={row.id}
                {...columns}
                muted={!row.active}
                className="relative min-h-11 hover:bg-surface-2"
              >
                <Td>
                  <Link
                    className="flex min-h-11 items-center break-all font-bold after:absolute after:inset-0"
                    href={"/leave/" + row.id}
                  >
                    {row.name}
                  </Link>
                  {!row.active && <span className="block text-xs text-muted">退職</span>}
                  {(shortage > 0 || minutes > 0) && (
                    <span className="block text-sm text-danger">
                      前借り {leaveAmount(shortage, minutes)}
                    </span>
                  )}
                </Td>
                <Td align="right">{metrics.get("残日数")}</Td>
                <Td
                  align="right"
                  className={
                    metrics.has("90 日以内に期限")
                      ? "max-md:col-span-2 max-md:text-left"
                      : "max-md:hidden"
                  }
                  label="90 日以内に期限"
                >
                  {metrics.get("90 日以内に期限") ?? "—"}
                </Td>
                <Td label="年 5 日" className="max-md:col-span-2">
                  <span
                    className={row.periods.at(-1)?.status === "期限切れで不足" ? "text-danger" : ""}
                  >
                    {progress(row)}
                  </span>
                </Td>
                <Td label="次の付与" className="max-md:col-span-2">
                  {nextGrant(row)}
                </Td>
              </TableRow>
            );
          })}
        </Table>
      )}
    </>
  );
}
