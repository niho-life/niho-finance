"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { confirmEvidenceCorrespondenceAction, setExpenseEvidenceDecisionAction } from "../actions";

interface Candidate {
  id: string;
  title: string;
  detail?: string;
}

export function EvidenceAssessment({
  id,
  message,
  recipient,
  allowExpense,
  decision,
  parent,
  followUps,
  candidates,
}: {
  id: string;
  message: string | null;
  recipient: string | null;
  allowExpense: boolean;
  decision: boolean | null;
  parent: Candidate | null;
  followUps: Candidate[];
  candidates: Candidate[];
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, transition] = useTransition();
  const run = (action: () => ReturnType<typeof setExpenseEvidenceDecisionAction>) => {
    setError(null);
    transition(async () => {
      const result = await action();
      if (result.ok) {
        setReason("");
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  };

  if (
    !message &&
    !recipient &&
    decision === null &&
    !parent &&
    !followUps.length &&
    !candidates.length
  )
    return null;

  return (
    <section
      aria-label="宛名と関連書類"
      className="grid gap-3 rounded-card border border-border p-3 text-sm"
    >
      {message ? <p className="font-bold text-warn">{message}</p> : null}
      {recipient ? <p className="break-words">読み取った宛名 {recipient}</p> : null}
      {decision === true ? <p>会社の経費として確認済み</p> : null}
      {decision === false ? <p>経費の対象外</p> : null}
      {parent ? (
        <p>
          同じ取引の証憑{" "}
          <Link href={`/books/evidence/${parent.id}`} className="font-bold underline">
            {parent.title}
          </Link>
        </p>
      ) : null}
      {followUps.length ? (
        <ul aria-label="同じ取引の続便" className="grid gap-1">
          {followUps.map((item) => (
            <li key={item.id}>
              <Link className="font-bold underline" href={`/books/evidence/${item.id}`}>
                {item.title}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {candidates.length ? (
        <div className="grid gap-2">
          <h2 className="font-bold">同じ請求かもしれません</h2>
          {candidates.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
              <Link href={`/books/evidence/${item.id}`} className="min-w-0 break-words underline">
                {item.title} {item.detail}
              </Link>
              <Button
                size="sm"
                disabled={pending}
                onClick={() => run(() => confirmEvidenceCorrespondenceAction(id, item.id))}
              >
                この取引に紐づける
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {allowExpense || decision !== null ? (
        <div className="grid gap-2">
          <label className="grid gap-1">
            <span className="text-xs font-bold">判断の理由</span>
            <Input
              value={reason}
              maxLength={200}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {allowExpense && decision === null ? (
              <>
                <Button
                  size="sm"
                  disabled={pending || !reason.trim()}
                  onClick={() =>
                    run(() => setExpenseEvidenceDecisionAction(id, { decision: true, reason }))
                  }
                >
                  会社の経費にする
                </Button>
                <Button
                  size="sm"
                  disabled={pending || !reason.trim()}
                  onClick={() =>
                    run(() => setExpenseEvidenceDecisionAction(id, { decision: false, reason }))
                  }
                >
                  対象外にする
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                disabled={pending || !reason.trim()}
                onClick={() =>
                  run(() => setExpenseEvidenceDecisionAction(id, { decision: null, reason }))
                }
              >
                判断を取り消す
              </Button>
            )}
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
