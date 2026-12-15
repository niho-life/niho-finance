"use client";

import type { DocumentPresetType } from "@niho-finance/db";
import { INVOICE_DOC_TYPE_LABELS } from "@niho-finance/ledger";
import { useState } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { saveDocumentApprovalSettingsAction } from "../actions";

const types = [
  "quote",
  "delivery",
  "invoice",
  "receipt",
  "purchase_order",
  "payment_notice",
] as const;

export function DocumentApprovalSettings({
  selected,
  approver,
}: {
  selected: DocumentPresetType[];
  approver: string | null;
}) {
  const toast = useToast();
  const [enabled, setEnabled] = useState(selected.length > 0);
  const form = useFormSubmit(saveDocumentApprovalSettingsAction, {
    reset: false,
    onSuccess: () => toast("発行の承認設定を保存しました"),
  });

  return (
    <section
      className="rounded-card border border-border bg-surface p-4 md:col-span-2"
      aria-labelledby="issue-approval-settings"
    >
      <h2 id="issue-approval-settings" className="mb-3 font-bold">
        発行の承認
      </h2>
      <form onSubmit={form.onSubmit} className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="enabled"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          発行に承認を求める
        </label>
        <fieldset hidden={!enabled} disabled={!enabled} className="space-y-2">
          <legend className="mb-2 text-sm font-bold">承認を求める書類</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {types.map((type) => (
              <label key={type} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="type"
                  value={type}
                  defaultChecked={selected.includes(type)}
                />
                {type === "receipt" ? "領収書" : INVOICE_DOC_TYPE_LABELS[type]}
              </label>
            ))}
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted">承認者</dt>
              <dd>申請者の上長、いなければ {approver ?? "設定 › 利用者 の既定の承認者"}</dd>
            </div>
            <div>
              <dt className="text-muted">申請できる人</dt>
              <dd>経理の役割でない利用者</dd>
            </div>
          </dl>
        </fieldset>
        {form.error ? (
          <p role="alert" className="text-sm text-danger">
            {form.error.error}
          </p>
        ) : null}
        <Button type="submit" variant="primary" disabled={form.pending}>
          保存する
        </Button>
      </form>
    </section>
  );
}
