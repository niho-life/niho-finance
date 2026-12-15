"use client";

import type { previewDocumentCsv } from "@niho-finance/db";
import {
  INVOICE_DOC_TYPE_LABELS,
  isSupplierDocument,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatYenDisplay } from "@/lib/format";
import { salesHref } from "@/lib/sales-query";
import { importDocumentCsvAction, previewDocumentCsvAction } from "./actions";

export function DocumentCsvImport({ type, template }: { type: InvoiceDocType; template: string }) {
  const router = useRouter();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState<{ file: File; key: string } | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewDocumentCsv>> | null>(
    null,
  );
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function inspect(inputFile: File) {
    setInput({ file: inputFile, key: crypto.randomUUID() });
    setPreview(null);
    setError("");
    const form = new FormData();
    form.set("file", inputFile);
    startTransition(async () => {
      const result = await previewDocumentCsvAction(type, form);
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });
  }

  function save() {
    if (!preview || preview.errors.length || !input) return;
    const form = new FormData();
    form.set("file", input.file);
    form.set("operationId", input.key);
    form.set("token", preview.token);
    setError("");
    startTransition(async () => {
      const result = await importDocumentCsvAction(type, form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast(`下書きを ${result.data.count} 通作りました`);
      setOpen(false);
      const href = isSupplierDocument(type)
        ? `/expenses?type=${type === "purchase_order" ? "purchase-order" : "payment-notice"}&queue=draft`
        : salesHref({ type, queue: "draft" });
      router.push(href);
      router.refresh();
    });
  }

  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        CSV から作る
      </Button>
      <Sheet
        title="CSV から作る"
        description={`${INVOICE_DOC_TYPE_LABELS[type]}の下書き`}
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        footer={
          <Button
            variant="primary"
            onClick={save}
            disabled={pending || !preview?.groups.length || Boolean(preview.errors.length)}
          >
            {pending ? "処理中…" : "下書きを作る"}
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={() => picker.current?.click()} disabled={pending}>
            ファイルを選ぶ
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".csv,text/csv"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) inspect(file);
            }}
          />
          <a
            href={`data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + template)}`}
            download="書類の雛形.csv"
            className="text-sm font-bold underline underline-offset-4"
          >
            雛形をダウンロード
          </a>
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {input && preview ? (
          <div className="mt-4 space-y-3">
            <p className="break-words text-sm">
              {input.file.name} · {preview.lineCount} 行 · {preview.groups.length} 通
            </p>
            {preview.groups.length ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="px-2 py-2">まとめる番号</th>
                      <th className="px-2">取引先</th>
                      <th className="px-2 text-right">行</th>
                      <th className="px-2 text-right">合計（円）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.groups.map((group) => (
                      <tr key={group.group} className="border-b border-border">
                        <td className="break-words px-2 py-2">{group.group}</td>
                        <td className="break-words px-2">{group.partner}</td>
                        <td className="px-2 text-right">{group.lines}</td>
                        <td className="px-2 text-right tabular-nums">
                          {group.total === null ? "—" : formatYenDisplay(BigInt(group.total))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {preview.errors.length ? (
              <div
                role="alert"
                className="space-y-2 rounded-card bg-danger-soft p-3 text-sm text-danger"
              >
                <p className="font-bold">
                  エラー {new Set(preview.errors.map(({ row }) => row)).size} 行
                </p>
                <ul className="space-y-1">
                  {preview.errors.map(({ row, message }, index) => (
                    <li key={`${row}-${index}`}>
                      {row} 行目 · {message}
                    </li>
                  ))}
                </ul>
                {preview.errors.some(({ missingPartner }) => missingPartner) ? (
                  <Link
                    className="font-bold underline underline-offset-4"
                    href="/settings/partners?section=import"
                  >
                    取引先を取り込む
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
