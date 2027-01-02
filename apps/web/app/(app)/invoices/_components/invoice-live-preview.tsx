"use client";

import type { InvoiceDraftFormValues } from "@niho-finance/db";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import type { InvoicePdfData } from "@/lib/pdf/invoice";
import { InvoiceDocument } from "./invoice-document";

export function InvoiceLivePreview({
  document: preview,
  values,
  pending,
  previewInvoiceId,
}: {
  document: InvoicePdfData | null;
  values: InvoiceDraftFormValues;
  pending: boolean;
  previewInvoiceId?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, startDownload] = useTransition();
  const mayDownload =
    preview !== null && Boolean(values.partnerId) && values.paymentMethods?.length !== 0;

  function download() {
    setError(null);
    startDownload(async () => {
      try {
        const response = await fetch("/invoices/preview/pdf", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...Object.fromEntries(Object.entries(values).filter(([key]) => key !== "internalMemo")),
            previewInvoiceId,
          }),
        });
        if (!response.ok) {
          const problem = (await response.json().catch(() => null)) as { error?: string } | null;
          setError(problem?.error ?? "PDFを書き出せませんでした。もう一度お試しください");
          return;
        }
        const name = response.headers
          .get("content-disposition")
          ?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
        const url = URL.createObjectURL(await response.blob());
        const link = window.document.createElement("a");
        link.href = url;
        link.download = name ? decodeURIComponent(name) : "下書き.pdf";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      } catch {
        setError("PDFを書き出せませんでした。もう一度お試しください");
      }
    });
  }

  return (
    <section aria-label="書類プレビュー" className="min-w-0 rounded-card bg-surface-2 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-extrabold">書類プレビュー</h2>
        <div className="flex flex-wrap gap-1">
          {preview ? (
            <Button size="sm" className="min-h-11" onClick={() => setExpanded(true)}>
              拡大する
            </Button>
          ) : null}
          <Button
            size="sm"
            className="min-h-11"
            onClick={download}
            disabled={pending || downloading || !mayDownload}
          >
            {downloading ? "書き出し中…" : "PDFを書き出す"}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="mb-2 text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      {preview ? (
        <InvoiceDocument detail={preview} compact />
      ) : (
        <p className="px-2 py-4 text-[13px] text-muted">
          発行日と明細を確認すると、書類の仕上がりを表示します
        </p>
      )}
      <Sheet open={expanded} onClose={() => setExpanded(false)} title="書類プレビュー">
        {preview ? <InvoiceDocument detail={preview} compact /> : null}
      </Sheet>
    </section>
  );
}
