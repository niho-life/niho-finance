"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input, Select } from "@/components/ui/form";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useFormSubmit } from "@/components/settings/inline";
import { exportAction } from "./actions";

export function ExportControls({ format }: { format: string }) {
  const router = useRouter();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(exportAction, {
    reset: false,
    onSuccess: (batch) => {
      if (!batch) return;
      window.location.assign("/export/download?id=" + encodeURIComponent(batch.id));
      toast(`${batch.count} 件を書き出しました`);
      router.refresh();
    },
  });
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <FormField label="形式" htmlFor="format" error={error?.error}>
        <Select id="format" name="format" defaultValue={format} disabled={pending}>
          <option value="freee">freee</option>
          <option value="yayoi">弥生</option>
        </Select>
      </FormField>
      <Button variant="primary" type="submit" disabled={pending}>
        書き出す
      </Button>
    </form>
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
