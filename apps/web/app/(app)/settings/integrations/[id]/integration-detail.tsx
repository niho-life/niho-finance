"use client";

import type { ScopeResource } from "@niho-finance/api";
import { useId, useState, useTransition } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";
import {
  issueIntegrationKeyAction,
  revokeIntegrationKeyAction,
  setIntegrationActiveAction,
  updateIntegrationAction,
} from "../actions";
import { IntegrationFields } from "../integration-fields";

const KEY_COLUMNS = {
  columns: "minmax(0,1.2fr) minmax(0,1.3fr) minmax(0,1.3fr) minmax(7rem,auto)",
  mobileColumns: "minmax(0,1fr) auto",
};

export interface KeyRow {
  id: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export function IntegrationDetail({
  integration,
  resources,
  keys,
  keyLimit,
}: {
  integration: { id: string; name: string; scopes: readonly string[]; isActive: boolean };
  resources: readonly ScopeResource[];
  keys: readonly KeyRow[];
  keyLimit: number;
}) {
  const { id, name, scopes, isActive } = integration;
  const formId = useId();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(
    (form: FormData) => updateIntegrationAction(id, form),
    { reset: false, onSuccess: () => toast("連携先を更新しました") },
  );
  return (
    <>
      <PageHeader
        title={name}
        meta={isActive ? "利用中" : "停止中"}
        back={{ href: "/settings/integrations", label: "外部連携" }}
        actions={<ActiveButton id={id} name={name} isActive={isActive} />}
      />
      <form
        id={formId}
        onSubmit={onSubmit}
        noValidate
        className="mb-8 flex max-w-2xl flex-col gap-4"
      >
        <IntegrationFields
          id={formId}
          resources={resources}
          name={name}
          scopes={scopes}
          error={error}
        />
        <Button type="submit" variant="primary" className="self-start" disabled={pending}>
          {pending ? "保存中…" : "保存する"}
        </Button>
      </form>
      <Keys integrationId={id} keys={keys} limit={keyLimit} />
    </>
  );
}

/** A confirmed action: the dialog stays open with the reason while it fails. */
function useConfirmed(onDone: () => void) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  function close() {
    setOpen(false);
    setError(null);
  }
  return {
    ask: () => setOpen(true),
    run: (action: () => Promise<ActionResult<null>>) =>
      startTransition(async () => {
        const result = await action();
        if (!result.ok) {
          setError(result.error);
          return;
        }
        close();
        onDone();
      }),
    pending,
    error,
    dialog: { open, error, pending, onCancel: close, variant: "danger" as const },
  };
}

function ActiveButton({ id, name, isActive }: { id: string; name: string; isActive: boolean }) {
  const toast = useToast();
  const change = useConfirmed(() => toast(isActive ? "停止しました" : "再開しました"));
  const apply = () => change.run(() => setIntegrationActiveAction(id, !isActive));
  if (!isActive) {
    return (
      <>
        {change.error ? (
          <p role="alert" className="text-[12px] font-bold text-danger">
            {change.error}
          </p>
        ) : null}
        <Button size="sm" onClick={apply} disabled={change.pending}>
          再開する
        </Button>
      </>
    );
  }
  return (
    <>
      <Button size="sm" onClick={change.ask}>
        停止する
      </Button>
      <ConfirmDialog
        {...change.dialog}
        title={`${name} を停止しますか`}
        confirmLabel="停止する"
        onConfirm={apply}
      >
        <p>この連携先からの要求をすべて断ります。</p>
      </ConfirmDialog>
    </>
  );
}

function Keys({
  integrationId,
  keys,
  limit,
}: {
  integrationId: string;
  keys: readonly KeyRow[];
  limit: number;
}) {
  /** The whole key, until this page is left. */
  const [issued, setIssued] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const valid = keys.filter((key) => key.revokedAt === null).length;

  function issue() {
    startTransition(async () => {
      const result = await issueIntegrationKeyAction(integrationId);
      setError(result.ok ? null : result.error);
      if (result.ok) setIssued(result.data);
    });
  }

  return (
    <section aria-labelledby={`${integrationId}-keys`}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id={`${integrationId}-keys`} className="text-[15px] font-bold">
          キー
        </h2>
        <span className="num text-[13px] text-muted">
          有効 {valid} / {limit} 本
        </span>
        <Button size="sm" className="ml-auto" onClick={issue} disabled={pending || valid >= limit}>
          {pending ? "発行中…" : "キーを発行する"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mb-2 text-[12px] font-bold text-danger">
          {error}
        </p>
      ) : null}
      {issued ? <IssuedKey value={issued} onDone={() => setIssued(null)} /> : null}
      {keys.length > 0 ? (
        <Table label="キー">
          <TableHead {...KEY_COLUMNS}>
            <Th>キー</Th>
            <Th>発行日時</Th>
            <Th>最後に使った日時</Th>
            <Th />
          </TableHead>
          {keys.map((key) => (
            <TableRow key={key.id} {...KEY_COLUMNS} muted={key.revokedAt !== null}>
              <Td className="break-all font-mono text-[13px]">{key.prefix}…</Td>
              <Td sm="full" label="発行日時" className="num max-md:order-last">
                {key.createdAt}
              </Td>
              <Td sm="full" label="最後に使った日時" className="num max-md:order-last">
                {key.lastUsedAt ?? "—"}
              </Td>
              <Td className="flex justify-end">
                {key.revokedAt === null ? (
                  <RevokeButton integrationId={integrationId} keyRow={key} />
                ) : (
                  <span className="text-[13px]">失効済み</span>
                )}
              </Td>
            </TableRow>
          ))}
        </Table>
      ) : null}
    </section>
  );
}

export function IssuedKey({
  value,
  onDone,
  title = "発行したキー（この画面を離れると表示できません）",
}: {
  value: string;
  onDone: () => void;
  title?: string;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      toast("キーを選択してコピーしてください");
    }
  }
  return (
    <div role="status" className="mb-3 rounded-card border border-border-2 bg-surface p-4">
      <p className="text-[13px] font-bold">{title}</p>
      <p className="mt-2 select-all break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-[13px]">
        {value}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={() => void copy()}>
          {copied ? "コピーしました" : "コピーする"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          閉じる
        </Button>
      </div>
    </div>
  );
}

function RevokeButton({ integrationId, keyRow }: { integrationId: string; keyRow: KeyRow }) {
  const toast = useToast();
  const revoke = useConfirmed(() => toast("キーを失効しました"));
  return (
    <>
      <Button size="sm" variant="ghost" onClick={revoke.ask}>
        失効する
      </Button>
      <ConfirmDialog
        {...revoke.dialog}
        title="キーを失効しますか"
        confirmLabel="失効する"
        onConfirm={() => revoke.run(() => revokeIntegrationKeyAction(integrationId, keyRow.id))}
      >
        <p>
          <span className="break-all font-mono">{keyRow.prefix}…</span>{" "}
          を使う要求をすべて断ります。元に戻せません。
        </p>
      </ConfirmDialog>
    </>
  );
}
