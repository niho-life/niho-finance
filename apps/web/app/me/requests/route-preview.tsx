import type { previewWorkflowRoute } from "@niho-finance/db";
import { Fragment } from "react";

export type Route = Awaited<ReturnType<typeof previewWorkflowRoute>>;

/** Who will approve, in order: 佐藤 → 田中. */
export function RoutePreview({ route }: { route: Route }) {
  return (
    <div role="status" className="border-y border-border py-3 text-sm">
      <p className="text-[12px] font-bold text-muted">承認</p>
      {"error" in route ? (
        <p className="mt-1 font-bold text-danger">{route.error}</p>
      ) : route.skipped ? (
        <p className="mt-1">承認なし（承認できる人がいない）</p>
      ) : (
        <ol className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
          {route.approvers.map(({ id, name }, index) => (
            <Fragment key={`${id}-${index}`}>
              {index ? (
                <li aria-hidden="true" className="text-muted-2">
                  →
                </li>
              ) : null}
              <li className="break-words">{name}</li>
            </Fragment>
          ))}
        </ol>
      )}
    </div>
  );
}
