import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import type { runDifferences } from "../_lib/views";

const COLUMNS = {
  columns: "minmax(0,1fr) minmax(0,1.7fr) repeat(3,minmax(0,0.8fr))",
  mobileColumns: "minmax(0,1fr) auto",
};

export function PayrollDifferences({
  differences,
}: {
  differences: ReturnType<typeof runDifferences>;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-[15px] font-extrabold">前月との差</h2>
      {differences?.people.length ? (
        <Table label="前月との差">
          <TableHead {...COLUMNS}>
            <Th>従業員</Th>
            <Th sm="hide">項目</Th>
            <Th align="right" sm="hide">
              前月（円）
            </Th>
            <Th align="right" sm="hide">
              今月（円）
            </Th>
            <Th align="right">増減（円）</Th>
          </TableHead>
          {differences.people.flatMap(({ employeeId, name, changes }) =>
            changes.map(({ label, before, after, delta, reason }, index) => (
              <TableRow {...COLUMNS} key={`${employeeId}-${index}`}>
                <Td key="person" className="min-w-0">
                  <span className="block break-words font-bold">{name}</span>
                  <span className="block text-xs text-muted md:hidden">
                    {label}
                    {reason ? ` · ${reason}` : ""}
                  </span>
                </Td>
                <Td key="item" sm="hide" className="min-w-0 text-sm">
                  {label}
                  {reason ? <span className="block text-xs text-muted">{reason}</span> : null}
                </Td>
                <Td key="before" align="right" sm="hide" className="num">
                  {before ?? "—"}
                </Td>
                <Td key="after" align="right" sm="hide" className="num">
                  {after ?? "—"}
                </Td>
                <Td key="delta" align="right" className="num">
                  {delta ?? "—"}
                </Td>
              </TableRow>
            )),
          )}
          <TableRow {...COLUMNS} className="bg-surface-2 font-bold">
            <Td>総支給の差（{differences.people.length} 人）</Td>
            <Td sm="hide" />
            <Td sm="hide" />
            <Td sm="hide" />
            <Td align="right" className="num">
              {differences.grossDifference}
            </Td>
          </TableRow>
        </Table>
      ) : (
        <p className="text-sm text-muted">
          {differences ? "前月と同じです。" : "前月の確定済みの支給があると差を確認できます。"}
        </p>
      )}
    </section>
  );
}
