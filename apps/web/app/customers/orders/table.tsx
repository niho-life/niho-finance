import type { ReactNode } from "react";
export function OrderTable({
  labels,
  rows,
  numeric,
}: {
  labels: string[];
  rows: { id: string; cells: ReactNode[] }[];
  numeric: number[];
}) {
  return (
    <table className="w-full table-fixed text-sm break-words max-md:block">
      <thead className="max-md:sr-only">
        <tr>
          {labels.map((label, i) => (
            <th
              key={label}
              scope="col"
              className={"p-2 text-muted " + (numeric.includes(i) ? "text-right" : "text-left")}
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-md:grid max-md:gap-3">
        {rows.map((row) => (
          <tr
            key={row.id}
            className="md:border-b md:border-border max-md:grid max-md:rounded-lg max-md:border max-md:border-border max-md:p-2"
          >
            {row.cells.map((cell, i) => (
              <td
                key={labels[i]}
                className={
                  (i === 0 ? "max-md:order-first " : "") +
                  "p-2 align-top max-md:flex max-md:justify-between max-md:gap-2 " +
                  (numeric.includes(i) ? "num text-right" : "") +
                  (labels[i] === "請求の残り" ? " max-md:order-1" : i > 0 ? " max-md:order-2" : "")
                }
              >
                {i > 0 && <span className="md:hidden shrink-0 text-muted">{labels[i]}</span>}
                <span className="min-w-0 break-words">{cell}</span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
