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
    <table className="w-full text-sm wrap-anywhere max-md:block">
      <thead className="max-md:sr-only">
        <tr>
          {labels.map((label, i) => (
            <th
              key={label}
              scope="col"
              className={
                "p-2 text-muted md:not-first:whitespace-nowrap " +
                (numeric.includes(i) ? "text-right" : "text-left")
              }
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
                colSpan={row.cells.length === 1 ? labels.length : undefined}
                className={
                  (i === 0 ? "max-md:order-first " : "md:whitespace-nowrap ") +
                  "p-2 align-top max-md:flex max-md:justify-between max-md:gap-2 " +
                  (numeric.includes(i) ? "num text-right" : "") +
                  (labels[i]?.startsWith("請求の残り")
                    ? " max-md:order-1"
                    : i > 0
                      ? " max-md:order-2"
                      : "")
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
