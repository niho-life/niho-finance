"use client";

import { displayDate } from "@niho-finance/ledger";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setNihoAppBankMatchAction } from "../actions";
import { DialogAlert, Modal } from "./modal";
import type { ClientStatementRow } from "./model";

export function NihoAppMatchDialog({
  row,
  onClose,
  onSaved,
}: {
  row: ClientStatementRow;
  onClose: () => void;
  onSaved: (linked: boolean) => void;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const candidates = row.nihoAppBankCandidates ?? [];
  function save(candidate: string | null) {
    start(async () => {
      setError(null);
      try {
        const result = await setNihoAppBankMatchAction(row.id, candidate);
        if (result.ok) onSaved(candidate !== null);
        else setError(result.error);
      } catch {
        setError("処理結果を確認できません。明細を読み込み直してください");
      }
    });
  }
  return (
    <Modal
      title="NIHO アプリの取引候補"
      onClose={onClose}
      busy={busy}
      onSubmit={() => {
        if (key) save(key);
      }}
      footer={
        <>
          {row.nihoAppBankMatch ? (
            <Button type="button" disabled={busy} onClick={() => save(null)}>
              紐づけを外す
            </Button>
          ) : null}
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            閉じる
          </Button>
          {candidates.length ? (
            <Button type="submit" variant="primary" disabled={busy || !key}>
              取引を紐づける
            </Button>
          ) : null}
        </>
      }
    >
      {row.nihoAppBankMatch === "cancelled" ? (
        <p role="status">NIHO アプリで取引が取り消されました。</p>
      ) : null}
      {row.nihoAppBankMatch === "changed" ? (
        <p role="status">NIHO アプリで取引が訂正されました。</p>
      ) : null}
      {candidates.length ? (
        <fieldset className="grid gap-2">
          <legend className="sr-only">紐づける取引</legend>
          {candidates.map((candidate) => (
            <label
              key={candidate.key}
              className="flex gap-2 rounded-card border border-border px-3 py-2"
            >
              <input
                type="radio"
                name="candidate"
                checked={key === candidate.key}
                disabled={busy}
                onChange={() => setKey(candidate.key)}
              />
              <span>
                <span className="block text-[13px] font-bold">{candidate.description}</span>
                <span className="text-[12px] text-muted">
                  {[
                    displayDate(candidate.date),
                    candidate.category,
                    `証憑 ${candidate.evidenceCount} 件`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="text-[13px] text-muted">金額と日付が一致する候補はありません。</p>
      )}
      <DialogAlert messages={error ? [error] : []} />
    </Modal>
  );
}
