import type { loadPriorPayPeople } from "@niho-finance/db";
import Link from "next/link";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatAmountDisplay } from "@/lib/format";

const COLUMNS = {
  columns: "minmax(0,1.6fr) minmax(0,1.4fr) repeat(3, minmax(0,1fr))",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};

type Person = Awaited<ReturnType<typeof loadPriorPayPeople>>[number];

function period({ firstMonth, lastMonth, missing }: Person): string {
  if (!firstMonth || !lastMonth) return missing ? "未登録" : "対象の給与なし";
  const [year, first] = firstMonth.split("-").map(Number);
  const [lastYear, last] = lastMonth.split("-").map(Number);
  return firstMonth === lastMonth
    ? `${year}年${first}月`
    : `${year}年${first}月〜${year === lastYear ? "" : `${lastYear}年`}${last}月`;
}

/** 登録状況: who has 導入前の給与, and the way to each person's records. */
export function PeopleTable({ people }: { people: Person[] }) {
  return (
    <Table label="従業員ごとの登録状況">
      <TableHead {...COLUMNS}>
        <Th>従業員</Th>
        <Th>支給月</Th>
        <Th align="right">課税支給（円）</Th>
        <Th align="right">社会保険料等（円）</Th>
        <Th align="right">源泉所得税（円）</Th>
      </TableHead>
      {people.map((person) => {
        const amounts = [
          ["課税支給", person.taxablePay],
          ["社会保険料等", person.socialInsurance],
          ["源泉所得税", person.withheld],
        ] as const;
        return (
          <TableRow key={person.employee.id} {...COLUMNS}>
            <Td className="font-semibold">
              <Link
                href={`/payroll/settings/prior-pay?employee=${encodeURIComponent(person.employee.id)}`}
                className="inline-flex min-h-11 items-center break-words underline-offset-4 hover:underline"
              >
                {person.employee.name}
              </Link>
            </Td>
            <Td className={person.missing ? "" : "text-muted"}>
              {period(person)}
              {person.gaps.length ? (
                <span className="block text-text">
                  {person.gaps.map((month) => Number(month.slice(5))).join("・")}月は未登録
                </span>
              ) : null}
            </Td>
            {amounts.map(([label, amount]) => (
              <Td key={label} align="right" sm="hide">
                {person.rows ? formatAmountDisplay(amount) : "—"}
              </Td>
            ))}
          </TableRow>
        );
      })}
    </Table>
  );
}
