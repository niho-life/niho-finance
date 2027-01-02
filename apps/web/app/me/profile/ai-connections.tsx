"use client";

import { useState, useTransition } from "react";
import { revokeAiConnectionAction, startAiConnectionAction } from "@/app/me/ai-actions";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";

/** Where each AI takes the address (their own help, January 2027). */
const SETTINGS: Record<string, { url: string; steps: string }> = {
  Claude: {
    url: "https://claude.ai/customize/connectors",
    steps: "「追加」からカスタムコネクタを選び、URL を貼り付ける",
  },
  ChatGPT: {
    url: "https://chatgpt.com/plugins",
    steps: "「＋」からカスタム MCP サーバーを選び、URL を貼り付ける。認証は OAuth",
  },
};

interface Client {
  name: string;
  connection: { id: string; areas: string; lastUsedAt: string | null } | null;
}

/** The AIs of the signed-in user (45-ai §2). */
export function AiConnections({ clients }: { clients: readonly Client[] }) {
  const toast = useToast();
  const [connecting, setConnecting] = useState<{ name: string; url: string } | null>(null);
  const [target, setTarget] = useState<Client | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();
  const settings = connecting ? SETTINGS[connecting.name] : undefined;

  function start(name: string) {
    startTransition(async () => {
      const result = await startAiConnectionAction(name);
      if (!result.ok) {
        toast(result.error);
        return;
      }
      setCopied(false);
      setConnecting({ name, url: result.data.url });
    });
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      toast("URL を選択してコピーしてください");
    }
  }

  function close() {
    setTarget(null);
    setError(null);
  }

  return (
    <section aria-labelledby="my-ai" className="mt-10 max-w-xl">
      <h2 id="my-ai" className="mb-2 text-[15px] font-bold">
        AI
      </h2>
      <ul className="divide-y divide-border border-y border-border text-sm">
        {clients.map((client) => (
          <li key={client.name} className="flex min-h-14 items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p>{client.name}</p>
              {client.connection ? (
                <p className="text-[12px] text-muted">
                  <span className="block">{client.connection.areas}</span>
                  最終利用 <span className="num">{client.connection.lastUsedAt ?? "なし"}</span>
                </p>
              ) : null}
            </div>
            {client.connection ? (
              <Button
                size="sm"
                variant="ghost"
                className="max-md:min-h-11"
                aria-label={`${client.name} を切断`}
                onClick={() => setTarget(client)}
              >
                切断
              </Button>
            ) : (
              <Button
                size="sm"
                className="max-md:min-h-11"
                aria-label={`${client.name} と接続`}
                aria-disabled={pending}
                onClick={() => start(client.name)}
              >
                接続
              </Button>
            )}
          </li>
        ))}
      </ul>

      <Sheet
        open={connecting !== null}
        onClose={() => setConnecting(null)}
        title={`${connecting?.name ?? ""} と接続`}
      >
        {connecting && settings ? (
          <ol className="flex flex-col gap-6 text-sm">
            <li>
              <p className="font-bold">1. URL をコピーする</p>
              <p className="mt-2 select-all break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-[13px]">
                {connecting.url}
              </p>
              <Button
                size="sm"
                className="mt-2 max-md:min-h-11"
                onClick={() => void copy(connecting.url)}
              >
                {copied ? "コピーしました" : "コピーする"}
              </Button>
            </li>
            <li>
              <p className="font-bold">2. {connecting.name} に追加する</p>
              <p className="mt-1 text-muted">{settings.steps}</p>
              <a
                href={settings.url}
                target="_blank"
                rel="noreferrer"
                className={buttonClass({ variant: "primary", className: "mt-2 min-h-11 w-full" })}
              >
                {connecting.name} を開く
              </a>
            </li>
            <li>
              <p className="font-bold">3. 開いた画面で許可する</p>
              <p className="mt-1 text-muted">このブラウザで 30 分以内</p>
            </li>
          </ol>
        ) : null}
      </Sheet>

      <ConfirmDialog
        open={target !== null}
        title={`${target?.name ?? ""} を切断しますか`}
        confirmLabel="切断する"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={close}
        onConfirm={() => {
          const id = target?.connection?.id;
          if (!id) return;
          startTransition(async () => {
            const result = await revokeAiConnectionAction(id);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            close();
            toast("切断しました");
          });
        }}
      >
        <p>{target?.name ?? "AI"} からは、会社の記録を読めなくなります。</p>
      </ConfirmDialog>
    </section>
  );
}
