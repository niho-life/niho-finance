import type { previewPriorPay } from "@niho-finance/db";
import { priorFields, priorLabel, type PriorField } from "@niho-finance/payroll";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatAmountDisplay } from "@/lib/format";
import { PRIOR_LABELS, TOTAL_NOTICE } from "./labels";

export type Preview = Awaited<ReturnType<typeof previewPriorPay>>;
type Row = Preview["rows"][number];

const TOTAL_COLUMNS = {
  columns: "minmax(0,1.6fr) 5rem repeat(3, minmax(0,1fr))",
  mobileColumns: "minmax(0,1fr) auto",
};
const ROW_COLUMNS = {
  columns: "3rem minmax(0,1.4fr) minmax(0,1.8fr) repeat(3, minmax(0,1fr))",
  mobileColumns: "3rem minmax(0,1fr) auto",
};
/** Shown in the row itself, or not amounts of the record. */
const SHOWN = new Set<PriorField>([
  "employee",
  "kind",
  "payMonth",
  "paymentDate",
  "fromMonth",
  "taxablePay",
  "socialInsurance",
  "employmentInsurance",
  "withheld",
  "taxColumn",
  "dependents",
]);
const MINUTES = new Set<PriorField>(["workMinutes", "overtime", "holiday", "night"]);

function extras(data: NonNullable<Row["data"]>): string {
  return priorFields
    .flatMap((key) => {
      if (SHOWN.has(key)) return [];
      const value = data[key as keyof typeof data];
      if (value === null || value === "" || value === 0n) return [];
      const text =
        typeof value === "bigint"
          ? `${formatAmountDisplay(value)} 円`
          : MINUTES.has(key)
            ? `${Math.floor(Number(value) / 60)} 時間 ${Number(value) % 60} 分`
            : String(value);
      return [`${PRIOR_LABELS[key]} ${text}`];
    })
    .join(" · ");
}

function taxText({ taxColumn, dependents }: NonNullable<Row["data"]>): string {
  if (taxColumn !== "kou") return "乙欄";
  return dependents === null ? "甲欄" : `甲欄 ${dependents} 人`;
}

/** The lines that say something: errors first, then warnings. */
export function Issues({ rows }: { rows: Row[] }) {
  const lines = (["errors", "warnings"] as const).flatMap((kind) =>
    rows.flatMap((row) => (row[kind].length ? [{ row, kind, text: row[kind].join(" · ") }] : [])),
  );
  if (!lines.length) return null;
  return (
    <ul className="max-h-80 space-y-1 overflow-y-auto text-sm">
      {lines.map(({ row, kind, text }) => (
        <li
          key={`${kind}-${row.line}`}
          className={`break-words ${kind === "errors" ? "text-danger" : ""}`}
        >
          {rows.length > 1 ? `${row.line} 行目 ${row.name}: ` : ""}
          {text}
        </li>
      ))}
    </ul>
  );
}

/** What a file or a pasted table registers: the totals to compare with the old software first. */
export function Review({ preview }: { preview: Preview }) {
  const errors = preview.rows.filter((row) => row.errors.length).length;
  return (
    <section className="min-w-0 space-y-3" aria-label="確認">
      <h2 className="font-bold">
        確認{errors ? <span className="ml-2 text-danger">{errors} 行に誤り</span> : null}
      </h2>
      {preview.notices.map((notice) => (
        <p key={notice} className="text-sm">
          {notice}
        </p>
      ))}
      <Issues rows={preview.rows} />
      <Table label="従業員ごとの合計">
        <TableHead {...TOTAL_COLUMNS}>
          <Th>従業員</Th>
          <Th align="right">月数</Th>
          <Th align="right">課税支給（円）</Th>
          <Th align="right">社会保険料等（円）</Th>
          <Th align="right">源泉所得税（円）</Th>
        </TableHead>
        {preview.totals.map((sum) => (
          <TableRow key={sum.employeeId} {...TOTAL_COLUMNS}>
            <Td className="font-semibold break-words">{sum.name}</Td>
            <Td align="right">{sum.months} か月</Td>
            <Td align="right" sm="full" label="課税支給">
              {formatAmountDisplay(sum.taxablePay)}
            </Td>
            <Td align="right" sm="full" label="社会保険料等">
              {formatAmountDisplay(sum.socialInsurance)}
            </Td>
            <Td align="right" sm="full" label="源泉所得税">
              {formatAmountDisplay(sum.withheld)}
            </Td>
          </TableRow>
        ))}
      </Table>
      <details>
        <summary className="min-h-11 cursor-pointer content-center text-sm font-bold">
          行ごとの内容（{preview.rows.length} 行）
        </summary>
        <Table label="行ごとの内容">
          <TableHead {...ROW_COLUMNS}>
            <Th align="right">行</Th>
            <Th>従業員</Th>
            <Th>支給</Th>
            <Th align="right">課税支給（円）</Th>
            <Th align="right">社会保険料等（円）</Th>
            <Th align="right">源泉所得税（円）</Th>
          </TableHead>
          {preview.rows.map(({ line, name, data }) => (
            <TableRow key={line} {...ROW_COLUMNS}>
              <Td align="right" className="text-muted">
                {line}
              </Td>
              <Td className="break-words">{name}</Td>
              <Td>
                {data ? (
                  <>
                    {priorLabel(data).replace("導入前 ", "")}
                    <span className="block text-[12px] text-muted">
                      {[data.paymentDate.replaceAll("-", "/"), taxText(data), extras(data)]
                        .filter(Boolean)
                        .join(" · ")}
                      {data.fromMonth ? ` · ${TOTAL_NOTICE}` : ""}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </Td>
              <Td align="right" sm="full" label="課税支給">
                {data ? formatAmountDisplay(data.taxablePay) : "—"}
              </Td>
              <Td align="right" sm="full" label="社会保険料等">
                {data ? formatAmountDisplay(data.socialInsurance + data.employmentInsurance) : "—"}
              </Td>
              <Td align="right" sm="full" label="源泉所得税">
                {data ? formatAmountDisplay(data.withheld) : "—"}
              </Td>
            </TableRow>
          ))}
        </Table>
      </details>
    </section>
  );
}
