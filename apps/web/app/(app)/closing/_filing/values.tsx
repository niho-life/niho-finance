import type { FilingSection } from "@niho-finance/reports";
import { formatYenDisplay } from "@/lib/format";
import { CopyFilingValue } from "./copy";

export function FilingValues({ sections }: { sections: readonly FilingSection[] }) {
  return (
    <div className="grid gap-2">
      {sections.map((section) => (
        <details key={section.id} className="rounded-card border border-border bg-surface">
          <summary className="cursor-pointer px-3 py-2.5 text-sm font-bold">
            {section.title}
          </summary>
          <div id={section.id} className="flex flex-wrap gap-x-3 px-3 pb-2 text-[12px] text-muted">
            <span>{section.edition}</span>
            {section.url ? (
              <a href={section.url} className="text-primary underline">
                記載要領
              </a>
            ) : null}
          </div>
          {section.rows.length ? (
            <dl className="divide-y divide-border border-t border-border">
              {section.rows.map((row, index) => (
                <div
                  key={index}
                  className="grid grid-cols-[minmax(0,1fr)_minmax(4rem,auto)] items-center gap-2 px-3 py-2"
                >
                  <dt className="min-w-0 break-words text-sm">
                    <span className="mr-2 text-[12px] text-muted">{row.field}</span>
                    {row.label}
                    <span className="block text-[11px] text-muted">{row.source}</span>
                  </dt>
                  <dd className="text-right text-sm">
                    {row.value === "資料なし" ? (
                      <span>資料なし</span>
                    ) : row.value === null ? (
                      <span className="text-warn">入力待ち</span>
                    ) : (
                      <CopyFilingValue
                        value={String(row.value)}
                        label={row.label}
                        display={
                          typeof row.value === "bigint" ? formatYenDisplay(row.value) : row.value
                        }
                      />
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="px-3 py-2 text-sm text-muted">対象明細なし</p>
          )}
        </details>
      ))}
    </div>
  );
}
