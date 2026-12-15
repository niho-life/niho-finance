"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { editInvoiceHref } from "../../invoices/_components/list-query";
import { createSupplierNoticeAction } from "./supplier-document-actions";

export interface NoticeOption {
  kind: "document" | "manual";
  id: string;
  partnerName: string;
  title: string;
  due: string;
  amount: string;
}

export function SupplierNoticePicker({ rows, list }: { rows: NoticeOption[]; list: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  const needle = query.normalize("NFKC").trim().toLowerCase();
  const shown = rows.filter(({ partnerName, title }) =>
    `${partnerName} ${title}`.normalize("NFKC").toLowerCase().includes(needle),
  );
  return (
    <>
      <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
        支払通知書を作る
      </Button>
      <Sheet
        open={open}
        title="支払予定を選ぶ"
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      >
        <Input
          type="search"
          aria-label="取引先・件名"
          placeholder="取引先・件名"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        {shown.length ? (
          <ul className="mt-4 divide-y divide-border">
            {shown.map(({ kind, id, partnerName, title, due, amount }) => (
              <li key={`${kind}:${id}`}>
                <button
                  type="button"
                  className="w-full px-2 py-3 text-left text-sm hover:bg-surface-2"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const result = await createSupplierNoticeAction({ kind, id });
                      if (!result.ok) return toast(result.error, { tone: "error" });
                      setOpen(false);
                      router.push(editInvoiceHref(result.data, list, true));
                    })
                  }
                >
                  <span className="block break-words font-bold">
                    {partnerName} · {title}
                  </span>
                  <span className="block text-xs text-muted">
                    {due} · {amount} 円
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-muted">対象の支払予定がありません</p>
        )}
      </Sheet>
    </>
  );
}

export function CopySupplierNoticeButton({ id, list }: { id: string; list: string }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const result = await createSupplierNoticeAction({ kind: "copy", id });
          if (!result.ok) return toast(result.error, { tone: "error" });
          router.push(editInvoiceHref(result.data, list, true));
        })
      }
    >
      複製して作る
    </Button>
  );
}
