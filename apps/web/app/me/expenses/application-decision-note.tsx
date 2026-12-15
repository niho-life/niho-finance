import { formatDateTime } from "@/lib/format";

export function ApplicationDecisionNote({
  status,
  history,
}: {
  status: string;
  history: readonly { action: string; at: string; by: string; reason?: string }[];
}) {
  const label =
    status === "returned"
      ? "差戻し"
      : status === "rejected"
        ? "却下"
        : status === "void"
          ? "取消"
          : null;
  const decision = label ? [...history].reverse().find((row) => row.action === label) : undefined;
  if (!decision) return null;
  return (
    <div className="mb-3 space-y-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
      <p className="whitespace-pre-wrap break-words font-semibold">{decision.reason || label}</p>
      <p className="break-words text-xs text-muted">
        {label} · {decision.by} · {formatDateTime(decision.at)}
      </p>
    </div>
  );
}
