"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Uploader } from "./uploader";

export function EmailForwarding({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  function copyAddress() {
    void navigator.clipboard.writeText(address).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }
  return (
    <details className="mb-4 text-[13px]">
      <summary className="w-fit cursor-pointer font-bold">メールで送る</summary>
      <p className="mt-2 text-muted">領収書・支払いメールを次の宛先に転送します。</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <code className="break-all">{address}</code>
        <Button size="sm" variant="secondary" type="button" onClick={copyAddress}>
          {copied ? "コピーしました" : "宛先をコピーする"}
        </Button>
      </div>
    </details>
  );
}

export function EmailEvidenceAttachments({
  id,
  awaiting,
  skipped,
  senderDomain,
  linkDomains,
  due,
  attachments,
}: {
  id: string;
  awaiting: boolean;
  skipped: number;
  senderDomain?: string | null;
  linkDomains?: string[];
  due?: string | null;
  attachments: { id: string; originalName: string | null }[];
}) {
  return (
    <section className="grid gap-2" aria-label="メールの証憑">
      {awaiting ? (
        <p className="text-[13px] text-muted">
          原本待ち。取得した請求書・領収書などを追加してください。
          {due ? <span className="ml-2 font-bold">取得期限 {due}</span> : null}
        </p>
      ) : null}
      {senderDomain ? <p className="text-[13px]">送信元 {senderDomain}</p> : null}
      {linkDomains?.length ? (
        <ul aria-label="本文のリンク先" className="grid gap-1 text-[13px]">
          {linkDomains.map((domain) => (
            <li key={domain} className="break-all">
              {domain}
              {senderDomain && senderDomain !== domain ? (
                <span className="ml-2 font-bold text-warn">送信元と別のサイトです</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {skipped ? (
        <p className="text-[13px] text-muted">
          取り込めなかった添付が {skipped} 件あります。元メールを確認してください。
        </p>
      ) : null}
      {attachments.length ? (
        <ul className="grid gap-1 text-[13px]">
          {attachments.map((document) => (
            <li key={document.id}>
              <Link
                className="break-all font-bold underline underline-offset-4"
                href={`/documents/${document.id}`}
              >
                {document.originalName ?? "添付された証憑"}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <Uploader emailOriginalId={id} compact />
    </section>
  );
}
