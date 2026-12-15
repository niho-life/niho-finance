"use client";

import type { DocumentMailTarget } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { uploadDocument } from "@/lib/documents/upload-client";
import { saveMailAttachmentAction } from "../actions";

export interface AttachmentRow {
  id: string;
  filename: string;
  byteSize: number;
}

export function MailAttachments({
  target,
  files,
  editable,
}: {
  target: DocumentMailTarget;
  files: AttachmentRow[];
  editable: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const maxBytes = 10 * 1024 * 1024;

  function add(file: File) {
    setError("");
    if (file.size + files.reduce((bytes, row) => bytes + row.byteSize, 0) > maxBytes) {
      setError("添付は合計 10 MB までです");
      return;
    }
    startTransition(async () => {
      const uploaded = await uploadDocument(file, {
        source: "upload",
        kind: "other",
        mailAttachmentOnly: true,
      });
      if (uploaded.outcome === "error") {
        setError(uploaded.message);
        return;
      }
      const result = await saveMailAttachmentAction(target, {
        id: uploaded.documentId,
        filename: file.name,
      });
      if (!result.ok) setError(result.error);
      router.refresh();
    });
  }

  return (
    <section className="my-6 space-y-3" aria-labelledby={id}>
      <h2 id={id} className="font-bold">
        メールの添付
      </h2>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {files.length ? (
        <ul className="divide-y divide-border">
          {files.map((file) => (
            <li key={file.id} className="flex items-center justify-between gap-2 py-2 text-sm">
              <span className="min-w-0 break-words">{file.filename}</span>
              {editable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  aria-label={`${file.filename} を外す`}
                  onClick={() => {
                    setError("");
                    startTransition(async () => {
                      const result = await saveMailAttachmentAction(target, {
                        ...file,
                        remove: true,
                      });
                      if (!result.ok) setError(result.error);
                      router.refresh();
                    });
                  }}
                >
                  外す
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {editable && files.length < 5 ? (
        <div className="max-w-sm">
          <FormField label="PDF・画像を追加" htmlFor={`${id}-file`} help="5 件・合計 10 MB まで">
            <Input
              id={`${id}-file`}
              accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic"
              type="file"
              disabled={pending}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) add(file);
              }}
            />
          </FormField>
        </div>
      ) : null}
    </section>
  );
}
