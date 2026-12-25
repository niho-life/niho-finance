"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { separateEmailAttachmentsAction, setEmailAttachmentDispositionAction } from "../actions";
import { readDocumentAction } from "../reading-actions";
import { ReasonDialog } from "./reason-dialog";
import { Uploader } from "./uploader";

export function EmailForwarding({
  address,
  lastReceived,
}: {
  address: string;
  /** 日時 and the sender's domain of the newest mail taken in; `null` before the first one. */
  lastReceived: string | null;
}) {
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
      <p className="mt-2 text-muted">領収書・支払いメールの転送先</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <code className="break-all">{address}</code>
        <Button size="sm" variant="secondary" type="button" onClick={copyAddress}>
          {copied ? "コピーしました" : "宛先をコピーする"}
        </Button>
      </div>
      <p className="mt-2 text-muted">最終受信 {lastReceived ?? "なし"}</p>
    </details>
  );
}

export function EmailEvidenceAttachments({
  id,
  awaiting,
  canRead,
  previouslyRead,
  readingFailure,
  skipped,
  senderDomain,
  linkDomains,
  due,
  subject,
  sender,
  sentAt,
  receivedOn,
  attachments,
  separateAvailable,
  showManualHint,
}: {
  id: string;
  awaiting: boolean;
  canRead: boolean;
  previouslyRead: boolean;
  /** Why the stored reading failed (`mailReadingFailure`), automatic or not. */
  readingFailure: string | null;
  separateAvailable: boolean;
  showManualHint: boolean;
  skipped: number;
  senderDomain?: string | null;
  linkDomains?: string[];
  due?: string | null;
  subject?: string | null;
  sender?: string | null;
  sentAt?: string | null;
  receivedOn?: string | null;
  attachments: {
    id: string;
    originalName: string | null;
    disposition: "evidence" | "other" | "review";
    confidence: "high" | "medium" | "low" | null;
    reason: string | null;
  }[];
}) {
  const evidence = attachments.filter(({ disposition }) => disposition !== "other");
  const other = attachments.filter(({ disposition }) => disposition === "other");
  const [selected, setSelected] = useState<string[]>([]);
  const [bulk, setBulk] = useState<"evidence" | "other" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [separating, setSeparating] = useState(false);
  const [separateError, setSeparateError] = useState<string | null>(null);
  function separate() {
    setSeparating(true);
    setSeparateError(null);
    void separateEmailAttachmentsAction(id)
      .then((result) => {
        if (result.ok) router.refresh();
        else setSeparateError(result.error);
      })
      .catch(() => setSeparateError("変更の結果を確認できません。画面を読み直してください"))
      .finally(() => setSeparating(false));
  }
  const [reading, setReading] = useState(false);
  const [readMessage, setReadMessage] = useState<string | null>(null);
  function readMail() {
    setReading(true);
    setReadMessage(null);
    void readDocumentAction(id)
      .then((result) => {
        if (!result.ok) setReadMessage(result.error);
        // A failed reading is stored: `readingFailure` shows why after the refresh.
        else router.refresh();
      })
      .catch(() => setReadMessage("読み取りの結果を確認できません。画面を読み直してください"))
      .finally(() => setReading(false));
  }
  const bulkItems = attachments.filter(
    (item) =>
      selected.includes(item.id) &&
      (bulk === "other" ? item.disposition !== "other" : item.disposition === "other"),
  );
  function toggle(id: string) {
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }
  return (
    <section className="grid gap-2" aria-label="メールの証憑">
      {subject ? (
        <p className="text-[13px]">
          <span className="font-bold">件名</span> {subject}
        </p>
      ) : null}
      {sender ? (
        <p className="text-[13px]">
          <span className="font-bold">送信元</span> {sender}
        </p>
      ) : null}
      {sentAt ? (
        <p className="text-[13px]">
          <span className="font-bold">送信日時</span> {sentAt}
        </p>
      ) : null}
      {receivedOn ? (
        <p className="text-[13px]">
          <span className="font-bold">受信日時</span> {receivedOn}
        </p>
      ) : null}
      {awaiting ? (
        <p className="text-[13px] text-muted">
          原本待ち
          {due ? <span className="ml-2 font-bold">取得期限 {due}</span> : null}
        </p>
      ) : null}
      {readingFailure ? (
        <p role="status" className="text-[13px] break-words text-warn">
          {readingFailure}
        </p>
      ) : null}
      {canRead ? (
        <div className="grid gap-1">
          <Button size="sm" variant="secondary" disabled={reading} onClick={readMail}>
            {reading ? "読み取り中" : previouslyRead ? "メールを読み取り直す" : "メールを読み取る"}
          </Button>
          {readMessage ? (
            <p role="alert" className="text-[13px] text-warn">
              {readMessage}
            </p>
          ) : null}
        </div>
      ) : null}
      {senderDomain ? <p className="text-[13px]">送信元ドメイン {senderDomain}</p> : null}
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
        <p className="text-[13px] text-muted">取込できなかった添付 {skipped} 件 · 元メールを確認</p>
      ) : null}
      {evidence.length ? (
        <div className="grid gap-1">
          <p className="text-[13px] font-bold">証憑</p>
          <ul className="grid gap-1 text-[13px]">
            {evidence.map((document) => (
              <li key={document.id} className="flex flex-wrap items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`${document.originalName ?? "添付"} を選択`}
                  checked={selected.includes(document.id)}
                  onChange={() => toggle(document.id)}
                />
                <Link
                  className="break-all font-bold underline underline-offset-4"
                  href={`/documents/${document.id}`}
                >
                  {document.originalName ?? "添付された証憑"}
                </Link>
                {document.disposition === "review" ? (
                  <span className="font-bold text-warn">証憑ではないかもしれません</span>
                ) : null}
                {document.reason ? <span className="text-muted">{document.reason}</span> : null}
                <EmailAttachmentDispositionButton
                  id={document.id}
                  emailId={id}
                  disposition="other"
                />
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="secondary"
            disabled={!evidence.some(({ id }) => selected.includes(id))}
            onClick={() => setBulk("other")}
          >
            選択した証憑をメールの添付に戻す
          </Button>
        </div>
      ) : null}
      {other.length ? (
        <div className="grid gap-1">
          <p className="text-[13px] font-bold">ほかの添付</p>
          <ul className="grid gap-1 text-[13px]">
            {other.map((document) => (
              <li key={document.id} className="flex flex-wrap items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`${document.originalName ?? "添付"} を選択`}
                  checked={selected.includes(document.id)}
                  onChange={() => toggle(document.id)}
                />
                <span className="break-all">{document.originalName ?? "添付"}</span>
                {document.reason ? <span className="text-muted">{document.reason}</span> : null}
                <EmailAttachmentDispositionButton
                  id={document.id}
                  emailId={id}
                  disposition="evidence"
                />
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="secondary"
            disabled={!other.some(({ id }) => selected.includes(id))}
            onClick={() => setBulk("evidence")}
          >
            選択した添付を証憑にする
          </Button>
        </div>
      ) : null}
      <ReasonDialog
        open={bulk !== null}
        title={bulk === "other" ? "メールの添付に戻す対象を確認" : "証憑にする対象を確認"}
        confirmLabel="一覧を確認して変更する"
        pending={pending}
        error={error}
        onCancel={() => {
          setBulk(null);
          setError(null);
        }}
        onConfirm={(reason) => {
          if (!bulk || !bulkItems.length) return;
          const ids = bulkItems.map(({ id }) => id);
          setPending(true);
          void setEmailAttachmentDispositionAction(ids, bulk, reason, id, ids)
            .then((result) => {
              setPending(false);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              setBulk(null);
              setSelected([]);
              setError(null);
              router.refresh();
            })
            .catch(() => {
              setPending(false);
              setError("変更の結果を確認できません。画面を読み直してください");
            });
        }}
      >
        <ul className="list-disc pl-5">
          {bulkItems.map((item) => (
            <li key={item.id}>{item.originalName ?? "添付"}</li>
          ))}
        </ul>
      </ReasonDialog>
      {separateAvailable ? (
        <Button
          className="w-fit"
          size="sm"
          variant="secondary"
          disabled={separating}
          onClick={separate}
        >
          添付ごとに記録する
        </Button>
      ) : null}
      {showManualHint ? (
        <p className="text-[13px] text-muted">本文から証憑を入力 · 領収書・受領した請求書</p>
      ) : null}
      {separateError ? (
        <p role="alert" className="text-[13px] text-warn">
          {separateError}
        </p>
      ) : null}
      <Uploader emailOriginalId={id} compact />
    </section>
  );
}

export function EmailAttachmentDispositionButton({
  id,
  emailId,
  disposition,
}: {
  id: string;
  emailId: string;
  disposition: "evidence" | "other";
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const label = disposition === "evidence" ? "証憑にする" : "メールの添付に戻す";
  return (
    <>
      <Button size="sm" variant="secondary" type="button" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <ReasonDialog
        open={open}
        title={label}
        confirmLabel={label}
        pending={pending}
        error={error}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={(reason) => {
          setPending(true);
          void setEmailAttachmentDispositionAction([id], disposition, reason, emailId).then(
            (result) => {
              setPending(false);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              setOpen(false);
              setError(null);
              router.refresh();
            },
          );
        }}
      />
    </>
  );
}
