"use client";

import type { AiArea } from "@niho-finance/db";
import { useState, useTransition } from "react";
import { AiAreaField } from "@/components/ai/area-field";
import { Button } from "@/components/ui/button";
import { approveAiRequestAction, denyAiRequestAction } from "./actions";

type Bound = Parameters<typeof denyAiRequestAction>[0];

export function ConsentForm({
  client,
  host,
  areas,
  bound,
}: {
  client: string;
  host: string;
  areas: readonly AiArea[];
  bound: Bound;
}) {
  const [chosen, setChosen] = useState<readonly AiArea[]>(areas);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = pending || done;

  function answer(run: () => ReturnType<typeof approveAiRequestAction>) {
    if (busy) return;
    startTransition(async () => {
      const result = await run();
      if (!result.ok || !result.data.url) {
        setError(result.ok ? "許可できませんでした" : result.error);
        return;
      }
      setDone(true);
      window.location.assign(result.data.url);
    });
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        answer(() => approveAiRequestAction(bound, form));
      }}
    >
      <AiAreaField
        legend="閲覧範囲"
        areas={areas}
        checked={areas}
        onChange={(area, checked) =>
          setChosen((current) =>
            checked ? [...current, area] : current.filter((value) => value !== area),
          )
        }
      />
      <p className="text-[13px] text-muted">
        AI が読んだ記録は {client} の会社に送られます。閲覧だけで、登録や変更はできません。
      </p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="primary"
          className="min-h-11"
          disabled={busy || chosen.length === 0}
        >
          許可する
        </Button>
        <Button
          variant="ghost"
          className="min-h-11"
          disabled={busy}
          onClick={() => answer(() => denyAiRequestAction(bound))}
        >
          許可しない
        </Button>
      </div>
      <p className="num text-[12px] text-muted">戻り先: {host}</p>
    </form>
  );
}
