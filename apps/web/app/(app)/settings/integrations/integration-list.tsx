"use client";

import type { ScopeResource } from "@niho-finance/api";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Sheet } from "@/components/ui/sheet";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { createIntegrationAction } from "./actions";
import { IntegrationFields } from "./integration-fields";

const COLUMNS = {
  columns: "minmax(0,2fr) minmax(0,1fr) minmax(0,1.4fr) minmax(0,.8fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

export interface IntegrationRow {
  id: string;
  name: string;
  isActive: boolean;
  scopeCount: number;
  lastUsedAt: string | null;
}

export function IntegrationList({
  rows,
  resources,
}: {
  rows: readonly IntegrationRow[];
  resources: readonly ScopeResource[];
}) {
  const [registering, setRegistering] = useState(false);
  const register = (
    <Button variant="primary" size="sm" onClick={() => setRegistering(true)}>
      連携先を登録する
    </Button>
  );
  return (
    <>
      <PageHeader
        title="外部連携"
        back={{ href: "/settings", label: "設定" }}
        actions={rows.length > 0 ? register : null}
      />
      {rows.length === 0 ? (
        <EmptyState title="連携先がありません" action={register} />
      ) : (
        <Table label="連携先">
          <TableHead {...COLUMNS}>
            <Th>名前</Th>
            <Th>権限</Th>
            <Th>最後に使った日時</Th>
            <Th>状態</Th>
          </TableHead>
          {rows.map((row) => (
            <TableRow key={row.id} {...COLUMNS} muted={!row.isActive}>
              <Td>
                <Link
                  href={`/settings/integrations/${row.id}`}
                  className="inline-flex max-w-full items-center break-words font-bold hover:underline max-md:min-h-11"
                >
                  {row.name}
                </Link>
              </Td>
              <Td sm="hide">{row.scopeCount} 件</Td>
              <Td sm="full" label="最後に使った日時" className="num max-md:order-last">
                {row.lastUsedAt ?? "—"}
              </Td>
              <Td>{row.isActive ? "利用中" : "停止中"}</Td>
            </TableRow>
          ))}
        </Table>
      )}
      {registering ? (
        <RegisterSheet resources={resources} onClose={() => setRegistering(false)} />
      ) : null}
    </>
  );
}

function RegisterSheet({
  resources,
  onClose,
}: {
  resources: readonly ScopeResource[];
  onClose: () => void;
}) {
  const id = useId();
  const router = useRouter();
  const { onSubmit, pending, error } = useFormSubmit(createIntegrationAction, {
    reset: false,
    // The next step is the key, on its page.
    onSuccess: (created) => router.push(`/settings/integrations/${created}`),
  });
  return (
    <Sheet
      open
      onClose={onClose}
      title="連携先の登録"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            キャンセル
          </Button>
          <Button type="submit" form={id} variant="primary" disabled={pending}>
            {pending ? "登録中…" : "登録する"}
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <IntegrationFields id={id} resources={resources} error={error} />
      </form>
    </Sheet>
  );
}
