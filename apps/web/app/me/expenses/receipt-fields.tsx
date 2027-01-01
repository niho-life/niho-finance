"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { NavIcon } from "@/components/app-shell/icons";
import { Button, buttonClass } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { preparePhoto } from "@/lib/documents/prepare-photo";
import type { ReadingSummary } from "@/lib/documents/reading-wait";
import { uploadExpenseReceiptAction } from "./actions";

export type ReceiptUpload = Awaited<ReturnType<typeof uploadExpenseReceiptAction>>;
export type ReceiptField = "spentOn" | "amount" | "description" | "taxRate" | "registrationNumber";

export async function uploadReceipt(file: File): Promise<ReceiptUpload> {
  try {
    const form = new FormData();
    form.set("file", await preparePhoto(file));
    return await uploadExpenseReceiptAction(form);
  } catch {
    return { ok: false, error: "写真を送れませんでした。もう一度試してください", fieldErrors: {} };
  }
}

const READ_RATES: readonly { rate: number; value: "10" | "8" }[] = [
  { rate: 10, value: "10" },
  { rate: 8, value: "8" },
];

export function receiptValues(reading: ReadingSummary) {
  const rate = reading.rates?.length === 1 ? reading.rates[0]?.rate : undefined;
  return {
    spentOn: reading.date ?? "",
    amount: reading.amount && /^[1-9][0-9]{0,8}$/.test(reading.amount) ? reading.amount : "",
    description: reading.partnerName?.slice(0, 60) ?? "",
    taxRate: READ_RATES.find((row) => row.rate === rate)?.value ?? ("" as const),
    registrationNumber: reading.registrationNumber ?? "",
  };
}

export function ReceiptPicker({
  id,
  file,
  savedUrl,
  savedName,
  required,
  status,
  error,
  choose,
  clear,
}: {
  id: string;
  file?: File | undefined;
  savedUrl?: string | undefined;
  savedName?: string | undefined;
  required: boolean;
  status?: string | undefined;
  error?: string | undefined;
  choose: (file: File) => void;
  clear: () => void;
}) {
  const [image, setImage] = useState<{ file: File; url: string }>();
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    if (!file?.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setImage({ file, url: reader.result });
    };
    reader.readAsDataURL(file);
    return () => reader.abort();
  }, [file]);
  const preview = file ? (image?.file === file ? image.url : undefined) : savedUrl;
  const chosen = Boolean(file || savedUrl || savedName);
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-[12px] font-bold text-muted">
        領収書{required ? <span className="ml-1 font-normal">必須</span> : null}
      </p>
      {chosen && !preview ? <p className="break-words text-sm">{file?.name ?? savedName}</p> : null}
      {preview ? (
        <>
          <Button
            className="h-auto w-full p-0"
            onClick={() => setZoom(true)}
            aria-label="領収書を拡大する"
          >
            <Image
              unoptimized
              width={480}
              height={480}
              src={preview}
              alt="領収書"
              className="max-h-48 max-w-full object-contain"
            />
          </Button>
          {zoom ? (
            <Sheet open wide title="領収書" onClose={() => setZoom(false)}>
              <Image
                unoptimized
                width={960}
                height={960}
                src={preview}
                alt="領収書"
                className="w-full"
              />
            </Sheet>
          ) : null}
        </>
      ) : null}
      {status ? (
        <p role="status" className="text-sm">
          {status}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <label
          className={`${buttonClass({ variant: "secondary" })} min-h-11 cursor-pointer has-disabled:pointer-events-none has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary`}
        >
          <NavIcon name="camera" className="size-5" />
          {chosen ? "選び直す" : "領収書を選ぶ"}
          <input
            id={id}
            className="sr-only"
            type="file"
            accept="image/*,application/pdf"
            aria-describedby={error ? `${id}-error` : undefined}
            aria-invalid={error ? true : undefined}
            onChange={(event) => {
              const selected = event.target.files?.[0];
              event.target.value = "";
              if (selected) choose(selected);
            }}
          />
        </label>
        {chosen ? (
          <Button variant="ghost" className="min-h-11" onClick={clear}>
            領収書を外す
          </Button>
        ) : null}
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-[12px] font-bold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
