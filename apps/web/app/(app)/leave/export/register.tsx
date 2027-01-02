import { toCsv } from "@niho-finance/ledger";
import { leaveAmount } from "@niho-finance/payroll";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfTable, PdfCell, PdfRow } from "@/lib/pdf/table";
import type { Person } from "../data";

const header = ["従業員", "基準日", "取得日数", "取得日", "導入前取得"];
export function registerRows(people: Pick<Person, "name" | "grants" | "history">[], year: number) {
  const from = year + "-01-01",
    through = year + "-12-31";
  return people.flatMap((person) => {
    const bases = person.grants
      .filter((g) => g.days > 0 && g.baseOn <= through && g.expiresOn >= from)
      .map((g) => g.baseOn);
    const uses = person.history.filter((u) => u.date >= from && u.date <= through);
    const opening = person.grants.reduce(
      (sum, g) => sum + (g.baseOn >= from && g.baseOn <= through ? g.openingUsed : 0),
      0,
    );
    if (!bases.length && !uses.length) return [];
    const total = uses.reduce((sum, u) => sum + u.days, opening);
    const minutes = uses.reduce((sum, u) => sum + (u.minutes ?? 0), 0);
    return [
      [
        person.name.trimStart(),
        bases.join("・"),
        minutes ? leaveAmount(total, minutes) : String(total),
        uses
          .map(
            (u) =>
              u.date +
              (u.minutes ? "（" + u.minutes / 60 + "時間）" : u.days === 0.5 ? "（半日）" : ""),
          )
          .join("、"),
        opening ? String(opening) : "",
      ],
    ];
  });
}
export function registerCsv(rows: string[][]) {
  return toCsv([header, ...rows]);
}

export function RegisterPdf({
  company,
  year,
  rows,
}: {
  company: string;
  year: number;
  rows: string[][];
}) {
  return (
    <ReportDocument title="年次有給休暇管理簿" company={company} periodLabel={year + " 年"}>
      <PdfTable>
        <PdfRow variant="header">
          {header.map((label) => (
            <PdfCell key={label}>{label}</PdfCell>
          ))}
        </PdfRow>
        {rows
          .flatMap(([name, bases, count, dates, opening]) => {
            const items = dates?.split("、") ?? [];
            if (!dates) return [[name, bases, count, dates, opening]];
            const parts = [];
            for (let i = 0; i < items.length; i += 15)
              parts.push([name, bases, count, items.slice(i, i + 15).join("、"), opening]);
            return parts;
          })
          .map((row, index) => (
            <PdfRow key={index}>
              {row.map((value, i) => (
                <PdfCell key={i}>{value}</PdfCell>
              ))}
            </PdfRow>
          ))}
      </PdfTable>
    </ReportDocument>
  );
}
