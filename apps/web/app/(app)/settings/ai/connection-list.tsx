"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { revokeAiConnectionAction } from "./actions";

interface Connection {
  id: string;
  client: string;
  user: string;
  areas: string;
  lastUsedAt: string | null;
}

/** Everyone's connections. The person's own ones are also in 登録情報. */
export function ConnectionList({ connections }: { connections: readonly Connection[] }) {
  const toast = useToast();
  const [target, setTarget] = useState<Connection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!connections.length) return null;

  function close() {
    setTarget(null);
    setError(null);
  }

  return (
    <section aria-labelledby="ai-connections">
      <h2 id="ai-connections" className="mb-1 text-[13px] font-bold">
        接続中の AI
      </h2>
      <ul className="divide-y divide-border border-y border-border">
        {connections.map((connection) => (
          <li key={connection.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1 text-sm">
              <p className="break-words">
                {connection.user}
                <span className="text-muted"> · {connection.client}</span>
              </p>
              <p className="text-[12px] text-muted">
                <span className="block">{connection.areas}</span>
                最終利用 <span className="num">{connection.lastUsedAt ?? "なし"}</span>
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="max-md:min-h-11"
              aria-label={`${connection.user}の ${connection.client} を切断`}
              onClick={() => setTarget(connection)}
            >
              切断
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={target !== null}
        title={`${target?.user ?? ""}の ${target?.client ?? ""} を切断しますか`}
        confirmLabel="切断する"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={close}
        onConfirm={() => {
          if (!target) return;
          startTransition(async () => {
            const result = await revokeAiConnectionAction(target.id);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            close();
            toast("切断しました");
          });
        }}
      >
        <p>この AI からは、会社の記録を読めなくなります。</p>
      </ConfirmDialog>
    </section>
  );
}
