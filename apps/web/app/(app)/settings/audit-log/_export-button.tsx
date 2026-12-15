"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export function AuditLogExportButton({ href, total }: { href: string; total: number }) {
  const [open, setOpen] = useState(false);
  const download = useRef<HTMLAnchorElement>(null);
  const count = total.toLocaleString("ja-JP");

  return (
    <>
      <Button size="sm" disabled={total === 0} onClick={() => setOpen(true)}>
        CSV で書き出す（{count} 件）
      </Button>
      <a ref={download} href={href} download hidden />
      <ConfirmDialog
        open={open}
        title={`${count} 件を CSV で書き出しますか`}
        confirmLabel="書き出す"
        onConfirm={() => {
          download.current?.click();
          setOpen(false);
        }}
        onCancel={() => setOpen(false)}
      >
        表示と絞り込みの条件に合う記録を CSV にします。書き出したことも監査ログに記録します。
      </ConfirmDialog>
    </>
  );
}
