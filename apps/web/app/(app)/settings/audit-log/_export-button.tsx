"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export function AuditLogExportButton({
  href,
  total,
  canIncludeValues,
}: {
  href: string;
  total: number;
  canIncludeValues: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [includeValues, setIncludeValues] = useState(false);
  const download = useRef<HTMLAnchorElement>(null);
  const count = total.toLocaleString("ja-JP");

  return (
    <>
      <Button size="sm" disabled={total === 0} onClick={() => setOpen(true)}>
        CSV で書き出す（{count} 件）
      </Button>
      <a ref={download} href={includeValues ? `${href}&values=include` : href} download hidden />
      <ConfirmDialog
        open={open}
        title={`${count} 件を CSV で書き出しますか`}
        confirmLabel="書き出す"
        onConfirm={() => {
          download.current?.click();
          setOpen(false);
          setIncludeValues(false);
        }}
        onCancel={() => {
          setOpen(false);
          setIncludeValues(false);
        }}
      >
        {canIncludeValues ? (
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeValues}
              onChange={(event) => setIncludeValues(event.currentTarget.checked)}
            />
            給与・個人情報の値を含める
          </label>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
