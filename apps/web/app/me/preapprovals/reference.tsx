import { parseYenInput } from "@niho-finance/ledger";
import Link from "next/link";
import { formatYenDisplay } from "@/lib/format";

export interface PreapprovalReference {
  id: string;
  title: string;
  estimatedAmount: bigint;
}

export function PreapprovalSummary({
  source,
  actual,
}: {
  source: PreapprovalReference;
  actual?: bigint;
}) {
  const difference = actual === undefined ? 0n : actual - source.estimatedAmount;
  return (
    <div className="space-y-1 text-sm">
      <p className="break-words">
        事前申請{" "}
        <Link className="underline underline-offset-4" href={`/me/preapprovals/${source.id}`}>
          {source.title}
        </Link>{" "}
        <span className="text-muted">概算 {formatYenDisplay(source.estimatedAmount)} 円</span>
      </p>
      {difference > 0n ? (
        <p className="font-bold text-warn">概算を {formatYenDisplay(difference)} 円超えています</p>
      ) : null}
    </div>
  );
}

export function PreapprovalReminder({
  amount,
  threshold,
}: {
  amount: bigint | string;
  threshold: bigint | null;
}) {
  const yen = typeof amount === "string" ? parseYenInput(amount) : amount;
  if (threshold === null || yen === null || yen < threshold) return null;
  return (
    <p role="status" className="rounded bg-warn-soft px-3 py-2 text-sm">
      {formatYenDisplay(threshold)}{" "}
      円以上の申請には事前申請が求められています。この申請には事前申請がありません。
    </p>
  );
}
