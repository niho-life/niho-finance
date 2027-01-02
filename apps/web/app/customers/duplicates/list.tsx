"use client";
import { Button, ButtonLink } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";
import type { listDuplicateCustomers } from "@niho-finance/db";
import { distinctAction } from "../actions";
import { customerUrl } from "../view";

type Pair = Awaited<ReturnType<typeof listDuplicateCustomers>>[number];
function PairRow({ item: { a, b, reasons } }: { item: Pair }) {
  const toast = useToast();
  async function mark(undo = false) {
    const result = await distinctAction(a.id, b.id, undo);
    if (!result.ok) toast(result.error, { tone: "error" });
    else if (undo) toast("元に戻しました");
    else
      toast("別の顧客として残しました", {
        action: { label: "元に戻す", run: () => void mark(true) },
      });
  }
  return (
    <article className="grid gap-3 border-b border-border py-4 md:grid-cols-[1fr_1fr_auto]">
      {[a, b].map((row) => (
        <div className="min-w-0 text-sm" key={row.id}>
          <strong>{row.name}</strong>
          <p>{[row.phone, row.mobile, row.email].filter(Boolean).join(" ・ ") || "—"}</p>
          <p>担当 {row.assignee || "—"}</p>
          <p>最後の対応 {row.lastRecord ? formatDateTime(row.lastRecord) : "—"}</p>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2 text-sm md:flex-col">
        <span>{reasons.map((reason) => "同じ" + reason).join("・")}</span>
        <ButtonLink href={customerUrl("/customers/merge", { a: a.id, b: b.id })}>比べる</ButtonLink>
        <Button variant="ghost" onClick={() => void mark()}>
          別の顧客として残す
        </Button>
      </div>
    </article>
  );
}
export function DuplicateList({ rows }: { rows: Pair[] }) {
  return rows.length ? (
    rows.map((item) => <PairRow key={item.a.id + item.b.id} item={item} />)
  ) : (
    <p>重複の候補はありません</p>
  );
}
