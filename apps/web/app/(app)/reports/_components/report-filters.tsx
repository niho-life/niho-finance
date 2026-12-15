import type { ReactNode } from "react";
import { COMPACT_CONTROL } from "./condition-form";

export function ReportFilters({ children }: { children: ReactNode }) {
  return (
    <details>
      <summary className={`control cursor-pointer whitespace-nowrap ${COMPACT_CONTROL}`}>
        絞り込み
      </summary>
      <div className="mt-1 grid max-w-[85vw] gap-2 rounded-card border border-border bg-surface p-3 shadow-md">
        {children}
      </div>
    </details>
  );
}
