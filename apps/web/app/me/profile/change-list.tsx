"use client";

import { useState, useTransition } from "react";
import type { listOwnProfileChanges } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { withdrawProfileChangeAction } from "./actions";

type Change = Awaited<ReturnType<typeof listOwnProfileChanges>>[number];
const STATUS = {
  pending: "確認待ち",
  accepted: "反映済み",
  returned: "差戻し",
  withdrawn: "取り下げ済み",
} as const;

function lines(change: Change["change"]) {
  if (change.kind === "name") return [`氏名 · ${change.name}`];
  if (change.kind === "address")
    return [`住所 · ${change.postalCode ?? ""} ${change.municipality} ${change.street}`];
  return [
    `振込先 · ${change.bankName} ${change.bankBranch}`,
    `${change.bankType === "ordinary" ? "普通" : "当座"} ${change.bankNumber} · ${change.bankHolder}`,
  ];
}

export function OwnProfileChanges({ changes }: { changes: Change[] }) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <section className="mt-6 max-w-xl space-y-3">
      <h2 className="font-bold">変更届の履歴</h2>
      <ul className="divide-y divide-border border-y border-border">
        {changes.map((request) => (
          <li key={request.id} className="space-y-2 py-3 text-sm">
            <p className="font-bold">
              {STATUS[request.status]} ·{" "}
              {request.createdAt.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}
            </p>
            <ul className="space-y-1">
              {lines(request.change).map((line) => (
                <li className="break-words" key={line}>
                  {line}
                </li>
              ))}
            </ul>
            {request.reason ? (
              <p className="rounded-lg bg-warn-soft p-2">経理からの連絡 · {request.reason}</p>
            ) : null}
            {request.status === "pending" ? (
              <Button
                size="sm"
                disabled={pending}
                onClick={() => {
                  setPendingId(request.id);
                  start(async () => {
                    const result = await withdrawProfileChangeAction(request.id);
                    setPendingId(null);
                    if (!result.ok) toast(result.error, { tone: "error" });
                    else toast("変更届を取り下げました");
                  });
                }}
              >
                {pending && pendingId === request.id ? "処理中…" : "取り下げる"}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
