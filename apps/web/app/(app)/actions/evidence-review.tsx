"use client";

import type { ActionItem } from "@niho-finance/db";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/lib/format";
import { linkDocumentAction } from "../documents/actions";
import { signedAmount, type ClientStatementRow } from "../statements/_components/model";

export function EvidenceReview({
  item,
  row,
  onClose,
  onBrowse,
  onEdit,
}: {
  item: ActionItem;
  row: ClientStatementRow;
  onClose: () => void;
  onBrowse: () => void;
  onEdit: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [linked, setLinked] = useState<string[]>([]);

  function link(id: string, record: boolean) {
    startTransition(async () => {
      setError("");
      const result = await linkDocumentAction({
        kind: "wallet_transaction",
        id: row.id,
        documentId: id,
      }).catch(() => null);
      if (!result?.ok) {
        setError(result?.error ?? "紐づけの結果を確認できません。画面を読み直してください");
        return;
      }
      setLinked((current) => [...current, id]);
      toast("証憑を明細に紐づけました");
      if (record) {
        router.push(`/statements?status=pending&item=${encodeURIComponent(row.id)}&record=1`);
        return;
      }
      router.refresh();
    });
  }

  return (
    <Sheet
      open
      title="証憑の照合"
      description={item.status}
      onClose={onClose}
      footer={
        <>
          <Button size="sm" onClick={onBrowse}>
            他の証憑を見る
          </Button>
          <Button size="sm" variant="primary" onClick={onEdit}>
            明細を確認
          </Button>
        </>
      }
    >
      <section aria-label="明細" className="mb-4 rounded-lg bg-surface-2 p-3 text-[13px]">
        <p className="font-bold">{row.descriptionRaw}</p>
        <p className="mt-1 text-muted">
          {formatDate(row.txnDate)} · {signedAmount(row.amount)} 円
        </p>
        <p className="text-muted">{row.counterpartyRaw ?? "取引先未設定"}</p>
      </section>
      <ul className="divide-y divide-border">
        {item.evidence?.map((candidate) => (
          <li key={candidate.id} className="py-3">
            <Link
              className="font-semibold break-words underline underline-offset-4"
              href={`/books/evidence/${candidate.id}`}
            >
              {candidate.title ?? "証憑"}
            </Link>
            <p className="my-1 text-[13px] text-muted">
              {formatDate(candidate.date)} ·{" "}
              {candidate.amount !== null
                ? `${signedAmount(candidate.amount)} 円`
                : candidate.foreignAmount
                  ? `${candidate.foreignAmount.currency} ${candidate.foreignAmount.amount}`
                  : "金額未確定"}
              {candidate.partner ? ` · ${candidate.partner}` : " · 取引先未設定"}
            </p>
            <p className="mb-2 text-[12px] text-muted">
              {candidate.samePartner ? "取引先が一致" : "参考候補 · 取引先を確認"}
              {candidate.days ? ` · 日付の差 ${candidate.days} 日` : " · 同日"}
            </p>
            <Button
              size="sm"
              disabled={pending || linked.includes(candidate.id)}
              onClick={() => link(candidate.id, !!candidate.foreignAmount)}
            >
              {linked.includes(candidate.id)
                ? "紐づけ済み"
                : candidate.foreignAmount
                  ? "紐づけて明細を記録"
                  : "この証憑を紐づける"}
            </Button>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </Sheet>
  );
}
