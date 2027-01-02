"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { manageInvoicePageAction } from "../actions";

export function InvoicePageControls({
  id,
  page: { created, stopped },
}: {
  id: string;
  page: { created: boolean; stopped: boolean };
}) {
  const [confirm, setConfirm] = useState<"renew" | "stop" | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const toast = useToast();
  const router = useRouter();

  function copy(menu: HTMLDialogElement | null) {
    setError("");
    startTransition(async () => {
      const request = manageInvoicePageAction(id, "copy");
      // Safari refuses a write that starts after the click: hand it the URL still being fetched.
      const written = (async () => {
        const text = request.then((result) => {
          if (!result.ok || !result.data) throw new Error("no URL");
          return new Blob([result.data], { type: "text/plain" });
        });
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
      })().then(
        () => true,
        () => false,
      );
      const result = await request;
      if (!result.ok) setError(result.error);
      else if (await written) {
        menu?.close();
        toast("URL をコピーしました");
      } else setUrl(result.data ?? "");
      router.refresh();
    });
  }

  function run(operation: "renew" | "stop") {
    setError("");
    setUrl("");
    startTransition(async () => {
      const result = await manageInvoicePageAction(id, operation);
      if (!result.ok) setError(result.error);
      else {
        setConfirm(null);
        toast(operation === "renew" ? "URL を作り直しました" : "受取ページを止めました");
      }
      router.refresh();
    });
  }

  function ask(operation: "renew" | "stop") {
    setError("");
    setConfirm(operation);
  }

  return (
    <>
      {!stopped ? (
        <Button disabled={pending} onClick={(event) => copy(event.currentTarget.closest("dialog"))}>
          受取ページの URL をコピー
        </Button>
      ) : null}
      {url ? (
        <FormField label="受取ページの URL" htmlFor={`page-url-${id}`}>
          <Input
            id={`page-url-${id}`}
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </FormField>
      ) : null}
      {created ? (
        <Button variant="ghost" disabled={pending} onClick={() => ask("renew")}>
          受取ページの URL を作り直す
        </Button>
      ) : null}
      {created && !stopped ? (
        <Button variant="ghost" disabled={pending} onClick={() => ask("stop")}>
          受取ページを止める
        </Button>
      ) : null}
      {!confirm && error ? (
        <p role="alert" className="break-words text-sm text-danger">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirm !== null}
        title={confirm === "renew" ? "受取ページの URL を作り直す" : "受取ページを止める"}
        confirmLabel={confirm === "renew" ? "作り直す" : "止める"}
        buttonClassName="min-h-11"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={() => {
          setError("");
          setConfirm(null);
        }}
        onConfirm={() => confirm && run(confirm)}
      >
        {confirm === "renew" ? "前の URL は開けなくなります" : null}
      </ConfirmDialog>
    </>
  );
}
