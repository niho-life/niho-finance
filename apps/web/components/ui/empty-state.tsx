import type { ReactNode } from "react";

/** One short status (about 30 characters) and an optional action button (05-ui-ux §4.1). */
export function EmptyState({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-card border border-dashed border-border-2 bg-surface px-5 py-6">
      <p className="text-[15px] font-bold">{title}</p>
      {action ? <div className="mt-1 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}
