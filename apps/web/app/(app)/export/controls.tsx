"use client";

import type { loadJournalExports } from "@niho-finance/db";
import Link from "next/link";
import { formatDate, formatAmountDisplay } from "@/lib/format";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Select } from "@/components/ui/form";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useFormSubmit } from "@/components/settings/inline";
import { exportAction } from "./actions";

const pendingColumns = {
  columns: "108px minmax(0,1fr) 140px",
  mobileColumns: "minmax(0,1fr) auto",
};

export function ExportControls({
  format,
  entries,
  viewer,
  writable,
  denied,
}: {
  format: string;
  entries: Awaited<ReturnType<typeof loadJournalExports>>["entries"];
  viewer: boolean;
  writable: boolean;
  denied: boolean;
}) {
  const [selected, setSelected] = useState<"freee" | "yayoi">(
    format === "yayoi" ? "yayoi" : "freee",
  );
  const router = useRouter();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(exportAction, {
    reset: false,
    onSuccess: (batch) => {
      if (!batch) return;
      window.location.assign("/export/download?id=" + encodeURIComponent(batch.id));
      toast(
        `${batch.count} 件を書き出しました` +
          (batch.remaining ? ` · 未渡し ${batch.remaining} 件` : ""),
      );
      router.refresh();
    },
  });
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-bold">未渡しの仕訳</h2>
        {denied ? (
          <p className="text-sm text-muted">書き出しには給与の閲覧権限が要ります</p>
        ) : (
          writable &&
          entries.length > 0 && (
            <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
              <FormField label="形式" htmlFor="format" error={error?.error}>
                <Select
                  id="format"
                  name="format"
                  value={selected}
                  onChange={(event) =>
                    setSelected(event.target.value === "yayoi" ? "yayoi" : "freee")
                  }
                  disabled={pending}
                >
                  <option value="freee">freee</option>
                  <option value="yayoi">弥生</option>
                </Select>
              </FormField>
              <Button variant="primary" type="submit" disabled={pending}>
                書き出す
              </Button>
            </form>
          )
        )}
      </div>
      {entries.length > 0 && (
        <Table label="未渡しの仕訳">
          <TableHead {...pendingColumns}>
            <Th>日付</Th>
            <Th>内容</Th>
            <Th align="right">金額（円）</Th>
          </TableHead>
          {entries.map((entry) => (
            <TableRow key={entry.id} {...pendingColumns}>
              <Td sm="full" className="num text-muted">
                {formatDate(entry.date)}
              </Td>
              <Td className="break-words">
                {!viewer && entry.href ? (
                  <Link href={entry.href} className="underline underline-offset-4">
                    {entry.description}
                  </Link>
                ) : (
                  entry.description
                )}
                {entry.reasons[selected] && (
                  <span className="block text-sm text-muted">{entry.reasons[selected]}</span>
                )}
              </Td>
              <Td align="right" className="break-all" label="円">
                {formatAmountDisplay(entry.amount)}
              </Td>
            </TableRow>
          ))}
        </Table>
      )}
    </>
  );
}

export function HistoryActions({
  id,
  no,
  count,
  cancellable,
}: {
  id: string;
  no: number;
  count: number;
  cancellable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();
  function cancel() {
    const form = new FormData();
    form.set("action", "cancel");
    form.set("id", id);
    startTransition(async () => {
      const result = await exportAction(form);
      if (!result.ok) return setError(result.error);
      setOpen(false);
      toast("書き出しを取り消しました");
      router.refresh();
    });
  }
  return (
    <div className="flex flex-wrap gap-2">
      <a
        className={buttonClass({ size: "sm" })}
        href={"/export/download?id=" + encodeURIComponent(id)}
        download
      >
        ファイルを取得
      </a>
      {cancellable && (
        <>
          <Button
            size="sm"
            onClick={() => {
              setError(undefined);
              setOpen(true);
            }}
          >
            取り消す
          </Button>
          <ConfirmDialog
            open={open}
            title={`第 ${no} 回の書き出しを取り消し、${count} 件を未渡しに戻します`}
            confirmLabel="取り消す"
            variant="danger"
            onCancel={() => setOpen(false)}
            onConfirm={cancel}
            pending={pending}
            error={error}
          />
        </>
      )}
    </div>
  );
}

const columns = { columns: "minmax(0,1fr) minmax(0,2fr)", mobileColumns: "minmax(0,1fr)" };
export function AccountNames({
  accounts,
}: {
  accounts: { id: string; name: string; exportName: string | null }[];
}) {
  const toast = useToast();
  const router = useRouter();
  const { onSubmit, pending, error } = useFormSubmit(exportAction, {
    reset: false,
    onSuccess: () => {
      toast("科目名を保存しました");
      router.refresh();
    },
  });
  return (
    <details>
      <summary className="cursor-pointer font-bold">会計ソフトの科目名</summary>
      <form onSubmit={onSubmit} className="mt-3 space-y-3">
        <input type="hidden" name="action" value="names" />
        <Table label="会計ソフトの科目名">
          <TableHead {...columns}>
            <Th>科目</Th>
            <Th>会計ソフトの科目名</Th>
          </TableHead>
          {accounts.map((account) => (
            <TableRow key={account.id} {...columns}>
              <Td className="break-words">{account.name}</Td>
              <Td>
                <Input
                  name={"name:" + account.id}
                  maxLength={100}
                  aria-label={account.name + "の会計ソフトの科目名"}
                  defaultValue={account.exportName ?? ""}
                  placeholder={account.name}
                  disabled={pending}
                />
              </Td>
            </TableRow>
          ))}
        </Table>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={pending}>
          保存する
        </Button>
      </form>
    </details>
  );
}
