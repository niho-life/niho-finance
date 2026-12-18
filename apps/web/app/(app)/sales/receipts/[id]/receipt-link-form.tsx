"use client";

import type { ReceiptLinkCandidate } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { linkStandaloneReceiptAction } from "../../../invoices/actions";

export function ReceiptLinkForm({
  receiptId,
  candidates,
}: {
  receiptId: string;
  candidates: readonly ReceiptLinkCandidate[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!candidates.length)
    return (
      <p className="text-sm text-muted">
        入金日・金額・税内訳が一致する入金済み取引がありません。売上の登録や入金確認後に紐づけられます。
      </p>
    );
  return (
    <form
      className="max-w-lg space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const candidate = candidates.find(({ id, kind }) => `${kind}:${id}` === selected);
        if (!candidate) return;
        startTransition(async () => {
          const result = await linkStandaloneReceiptAction(receiptId, {
            id: candidate.id,
            kind: candidate.kind,
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast("領収書と取引を紐づけました");
          router.refresh();
        });
      }}
    >
      <FormField label="入金済みの取引" htmlFor="receipt-link" error={error ?? undefined}>
        <Select
          id="receipt-link"
          value={selected}
          onChange={(event) => setSelected(event.currentTarget.value)}
          required
        >
          <option value="">選択してください</option>
          {candidates.map((candidate) => (
            <option
              key={`${candidate.kind}:${candidate.id}`}
              value={`${candidate.kind}:${candidate.id}`}
            >
              {candidate.recipient ? `${candidate.recipient} · ` : ""}
              {candidate.label}
            </option>
          ))}
        </Select>
      </FormField>
      <Button type="submit" disabled={!selected || pending}>
        {pending ? "紐づけ中…" : "取引に紐づける"}
      </Button>
    </form>
  );
}
