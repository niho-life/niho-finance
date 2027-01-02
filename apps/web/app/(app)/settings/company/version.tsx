import { todayInJapan } from "@niho-finance/db";
import { formatDate } from "@/lib/format";
import type { UpdateStatus } from "@/lib/update-status";

export function Version({ status }: { status: UpdateStatus }) {
  const value = status === "invalid" ? null : status;
  const date = (time: string | null | undefined) =>
    formatDate(time ? todayInJapan(new Date(time)) : null);
  return (
    <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
      <span>バージョン {value?.version ?? process.env.NIHO_FINANCE_VERSION}</span>
      {status && (
        <>
          <span>最終確認日 {date(value?.checkedAt)}</span>
          <span>最終更新日 {date(value?.appliedAt)}</span>
        </>
      )}
    </div>
  );
}
