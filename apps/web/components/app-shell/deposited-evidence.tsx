import Link from "next/link";
import { formatDate, formatYenDisplay } from "@/lib/format";
import type { CompleteResponse } from "@/lib/documents/api-types";
import { ButtonLink } from "@/components/ui/button";

export type DepositedFile = { id: string; name: string; items?: CompleteResponse["items"] };

export function DepositedEvidence({
  files,
  onNavigate,
}: {
  files: readonly DepositedFile[];
  onNavigate?: () => void;
}) {
  if (files.length === 0) return null;
  const [only] = files;
  return (
    <div className="space-y-2 px-2 py-3">
      <p className="text-sm font-bold" role="status">
        {files.length} 枚を預けました
      </p>
      <ul className="divide-y divide-border text-sm">
        {files.map(({ id, name, items }) => (
          <li key={id} className="break-all py-1.5">
            <Link
              href={`/documents/${id}?origin=actions`}
              onClick={onNavigate}
              className="underline underline-offset-4"
            >
              {name}
            </Link>
            <span className="ml-2 text-xs text-muted">
              {items?.reading
                ? "読み取り中"
                : [
                    items?.date ? formatDate(items.date) : null,
                    items?.amount ? `${formatYenDisplay(BigInt(items.amount))} 円` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "保存済み"}
            </span>
          </li>
        ))}
      </ul>
      {files.length === 1 && only ? (
        <ButtonLink
          href={`/record?type=expense&document=${encodeURIComponent(only.id)}`}
          onClick={onNavigate}
          size="sm"
        >
          今すぐ記録する
        </ButtonLink>
      ) : null}
    </div>
  );
}
