"use client";

import {
  displayDate,
  INVOICE_DOC_TYPE_LABELS,
  invoiceNumberLabel,
  type CalendarDate,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { undoManualInvoiceSendingAction } from "../actions";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, FormField, Input, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { entryNo } from "@/lib/format";
import type { InvoiceActionResult } from "../write";
import type { SentInvoiceMail } from "../_lib/mail";
import { CopySupplierNoticeButton } from "../../expenses/_components/supplier-notice-picker";
import { editInvoiceHref, newInvoiceHref } from "./list-query";
import {
  discardInvoiceDraftAction,
  issueInvoiceAction,
  markInvoiceSentAction,
  sendInvoiceMailAction,
  resolveInvoiceMailAction,
  voidInvoiceAction,
  type IssuedInvoice,
} from "../actions";

/** What the operations of the detail need (no bigint: amounts come formatted). */
export interface InvoiceOperationsModel {
  id: string;
  docType: InvoiceDocType;
  /** 「請求書 INV-2026-0001」 / 「請求書（下書き）」. */
  name: string;
  partnerName: string;
  /** The partner's email: the default destination of 送付済みにする. */
  partnerEmail: string | null;
  sentTo: string | null;
  sentAt: string | null;
  pdfDocumentId: string | null;
  remind: boolean;
  mailAttempt: { key: string; canResolve: boolean } | null;
  /** 合計, formatted (`138,622`). */
  advance?: boolean;
  totalText: string;
  issueDate: CalendarDate;
  revenueDate?: CalendarDate;
  /** The number the issue would give now (drafts). */
  plannedNumber: string | null;
  revisionSourceNumber?: string;
  qualified: boolean;
  /** The 売掛金 entry an invoice's void reverses. */
  receivableNo: number | null;
  canEdit: boolean;
  canIssue: boolean;
  /** A draft: 発行 is shown, disabled while `canIssue` is false. */
  isDraft: boolean;
  canDiscard: boolean;
  canSend: boolean;
  canVoid: boolean;
  canCopy: boolean;
  /** 「この内容で定期請求を作る」 (18 §14.5): an issued, sent or paid invoice. */
  canMakeRecurring: boolean;
  listQuery: string;
  /** メールで送付 (18 §11): the form's defaults and the attachment's name; `null` for drafts and void. */
  mail: {
    to: string;
    cc?: string;
    subject: string;
    text: string;
    replyTo?: string | null;
    attachmentName: string;
    attachments: { id: string; filename: string }[];
  } | null;
}

/** A dialog's state: open, its pending call and the last error. */
function useDialog() {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  return {
    open,
    error,
    pending,
    setError,
    show: () => setOpen(true),
    close: () => {
      setOpen(false);
      setError(null);
    },
    run<T>(call: () => Promise<InvoiceActionResult<T>>, onDone: (data: T, notice: string) => void) {
      startTransition(async () => {
        const result = await call();
        if (!result.ok) {
          if (result.refresh) {
            setOpen(false);
            setError(null);
            toast(result.error);
            router.refresh();
            return;
          }
          setError(result);
          return;
        }
        setError(null);
        setOpen(false);
        onDone(result.data, result.notice ? `。${result.notice}` : "");
      });
    },
  };
}

const REASON_REQUIRED = "理由を入力してください";

function Facts({ rows }: { rows: readonly [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[14px]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="num min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 発行 (18 §9.3): the confirmation tells the planned number, the form and the 売掛金 entry. */
export function InvoiceIssueButton({ model }: { model: InvoiceOperationsModel }) {
  const router = useRouter();
  const toast = useToast();
  const dialog = useDialog();
  const typeLabel = INVOICE_DOC_TYPE_LABELS[model.docType];
  const issueLabel = model.revisionSourceNumber ? "修正版を発行" : "発行";
  return (
    <>
      <Button variant="primary" size="sm" disabled={!model.canIssue} onClick={dialog.show}>
        {issueLabel}
      </Button>
      <ConfirmDialog
        open={dialog.open}
        title={model.revisionSourceNumber ? "修正版を発行します" : `${typeLabel}を発行します`}
        confirmLabel={issueLabel}
        pending={dialog.pending}
        error={formLevelErrors(dialog.error, () => false).join(" / ") || null}
        onCancel={dialog.close}
        onConfirm={() =>
          dialog.run(
            () => issueInvoiceAction(model.id),
            (data: IssuedInvoice) => {
              if (data.pdfDocumentId) {
                toast(`${invoiceNumberLabel(data.number)} を発行し、PDF を証憑に保存しました`);
              } else {
                toast(
                  `${invoiceNumberLabel(data.number)} を発行しました。PDF は証憑に保存できませんでした。詳細の「PDF を証憑に保存」から保存し直します`,
                  { tone: "error" },
                );
              }
              router.refresh();
            },
          )
        }
      >
        <Facts
          rows={[
            ["取引先", model.partnerName],
            ["合計", `${model.totalText} 円`],
            [
              "番号",
              model.plannedNumber
                ? `${model.plannedNumber}（予定。発行の時点で確定します）`
                : "発行の時点で付きます",
            ],
            ["様式", model.advance ? "前受金" : model.qualified ? "適格請求書" : "区分記載請求書"],
          ]}
        />
        {model.advance ? (
          <p>発行では売上を計上しません。入金したときに前受金に計上します</p>
        ) : model.docType === "invoice" ? (
          <p className="mt-3">
            <span className="num font-bold">
              {displayDate(model.revenueDate ?? model.issueDate)}
            </span>{" "}
            付で 売掛金 <span className="num font-bold">{model.totalText}</span> 円 / 売上
            を計上します。
          </p>
        ) : null}
        <p className="mt-2 text-[13px] text-muted">
          {model.revisionSourceNumber
            ? `修正版を発行すると元の見積書 ${model.revisionSourceNumber} を無効にします。宛先への送付は発行後に操作できます。`
            : "発行した書類は書き換えられません。"}
        </p>
      </ConfirmDialog>
    </>
  );
}

/** 送付済みにする (18 §9.3): the destination is optional (the partner's email first). */
function SendButton({ model }: { model: InvoiceOperationsModel }) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const dialog = useDialog();
  const [sentTo, setSentTo] = useState(model.partnerEmail ?? model.sentTo ?? "");
  return (
    <>
      <Button size="sm" onClick={dialog.show}>
        送付済みにする
      </Button>
      <ConfirmDialog
        open={dialog.open}
        title={`${model.name} を送付済みにします`}
        confirmLabel="送付済みにする"
        pending={dialog.pending}
        error={formLevelErrors(dialog.error, (field) => field === "sentTo").join(" / ") || null}
        onCancel={dialog.close}
        onConfirm={() =>
          dialog.run(
            () => markInvoiceSentAction(model.id, { sentTo }),
            () => {
              toast(`${model.name} を送付済みにしました`);
              router.refresh();
            },
          )
        }
      >
        <p>送付した日時と宛先を記録します。</p>
        <div className="mt-3">
          <FormField
            label="宛先"
            htmlFor={`${id}-sent-to`}
            help="メールアドレスや送付の方法（任意）"
            error={dialog.error?.fieldErrors.sentTo}
          >
            <Input
              id={`${id}-sent-to`}
              value={sentTo}
              maxLength={200}
              onChange={(event) => setSentTo(event.currentTarget.value)}
            />
          </FormField>
        </div>
      </ConfirmDialog>
    </>
  );
}

/**
 * メールで送付 (18 §11): the partner's address, a subject and a plain-text body (both editable) with
 * the PDF attached. A mail that went out records 送付済み; in development (`NIHO_FINANCE_MAIL=log`)
 * it is only logged and nothing is recorded.
 */
export function MailButton({
  correctAddress = false,
  model,
  mail,
  sent,
  primary,
}: {
  model: InvoiceOperationsModel;
  correctAddress?: boolean;
  mail: NonNullable<InvoiceOperationsModel["mail"]>;
  sent: boolean;
  primary: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const dialog = useDialog();
  const [key, setKey] = useState("");
  const [to, setTo] = useState(mail.to);
  const [cc, setCc] = useState(mail.cc ?? "");
  const [subject, setSubject] = useState(mail.subject);
  const [text, setText] = useState(mail.text);
  const fields = new Set(["to", "cc", "subject", "text"]);
  return (
    <>
      <Button
        size="sm"
        className="min-h-11"
        variant={primary ? "primary" : "secondary"}
        onClick={() => {
          setKey(crypto.randomUUID());
          dialog.show();
        }}
      >
        {correctAddress
          ? "宛先を直して送る"
          : model.remind
            ? "催促のメールを送る"
            : sent
              ? "メールで再送"
              : "メールで送付"}
      </Button>
      <ConfirmDialog
        open={dialog.open}
        title={
          model.remind ? `${model.name} の入金を催促します` : `${model.name} をメールで送付します`
        }
        confirmLabel="送付"
        buttonClassName="min-h-11"
        pending={dialog.pending}
        error={formLevelErrors(dialog.error, (field) => fields.has(field)).join(" / ") || null}
        onCancel={dialog.close}
        onConfirm={() =>
          dialog.run(
            () =>
              sendInvoiceMailAction(model.id, {
                key,
                to,
                cc,
                subject,
                text,
                sentAt: model.sentAt,
                pdfDocumentId: model.pdfDocumentId,
                attachmentIds: mail.attachments.map(({ id }) => id),
              }),
            (sent: SentInvoiceMail, notice) => {
              toast(
                (sent.recorded
                  ? `${model.name} を ${sent.to.join(", ")} にメールで送付しました`
                  : "開発用の設定（NIHO_FINANCE_MAIL=log）のため、メールは送らずにログに出しました。送付の記録はしていません") +
                  notice,
              );
              router.refresh();
            },
          )
        }
      >
        <div className="flex flex-col gap-3">
          {mail.replyTo ? <p className="break-words text-sm">返信先 {mail.replyTo}</p> : null}
          {mail.attachments.length ? (
            <p className="text-sm break-words">
              添付 {mail.attachments.map(({ filename }) => filename).join("、")}
            </p>
          ) : null}
          <FormField
            label="宛先"
            htmlFor={`${id}-to`}
            required
            help="複数はカンマで区切ります（5 件まで）"
            error={dialog.error?.fieldErrors.to}
          >
            <Input
              id={`${id}-to`}
              type="email"
              multiple
              autoComplete="email"
              value={to}
              maxLength={1280}
              onChange={(event) => setTo(event.currentTarget.value)}
            />
          </FormField>
          <FormField label="CC（任意）" htmlFor={`${id}-cc`} error={dialog.error?.fieldErrors.cc}>
            <Input
              id={`${id}-cc`}
              value={cc}
              onChange={(event) => setCc(event.target.value)}
              maxLength={1280}
            />
          </FormField>
          <FormField
            label="件名"
            htmlFor={`${id}-subject`}
            required
            error={dialog.error?.fieldErrors.subject}
          >
            <Input
              id={`${id}-subject`}
              value={subject}
              maxLength={200}
              onChange={(event) => setSubject(event.currentTarget.value)}
            />
          </FormField>
          <FormField
            label="本文"
            htmlFor={`${id}-text`}
            required
            error={dialog.error?.fieldErrors.text}
          >
            <Textarea
              id={`${id}-text`}
              value={text}
              rows={12}
              maxLength={5000}
              className="min-h-56 text-[14px]"
              onChange={(event) => setText(event.currentTarget.value)}
            />
          </FormField>
          <p className="text-[12px] break-all text-muted">添付: {mail.attachmentName}</p>
        </div>
      </ConfirmDialog>
    </>
  );
}

/**
 * 無効にする (18 §9.3): the reason is required; an invoice's 売掛金 entry is reversed. With 「複製して
 * 新しい下書きを作る」 the new form opens on a copy.
 */
function VoidButton({ model }: { model: InvoiceOperationsModel }) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const dialog = useDialog();
  const [reason, setReason] = useState("");
  const [copy, setCopy] = useState(false);

  useEffect(() => {
    if (dialog.open) document.getElementById(`${id}-reason`)?.focus();
  }, [dialog.open, id]);

  function confirm() {
    if (reason.trim() === "") {
      dialog.setError({
        ok: false,
        error: REASON_REQUIRED,
        fieldErrors: { reason: REASON_REQUIRED },
      });
      return;
    }
    dialog.run(
      () => voidInvoiceAction(model.id, { reason }),
      (_, notice) => {
        toast(`${model.name} を無効にしました${notice}`);
        if (copy) router.push(`/invoices/new?copy=${model.id}`);
        else router.refresh();
      },
    );
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger! hover:text-danger!"
        onClick={dialog.show}
      >
        無効にする
      </Button>
      <ConfirmDialog
        open={dialog.open}
        title={`${model.name} を無効にします`}
        confirmLabel="無効にする"
        variant="danger"
        pending={dialog.pending}
        error={formLevelErrors(dialog.error, (field) => field === "reason").join(" / ") || null}
        onCancel={dialog.close}
        onConfirm={confirm}
      >
        <p>書類 1 件 · {model.totalText} 円</p>
        {model.receivableNo !== null ? (
          <p>
            売掛金の仕訳 {entryNo(model.receivableNo)} を反対仕訳で取り消します（
            <span className="num">{displayDate(model.issueDate)}</span>{" "}
            付。締め済みなら開いている最初の日付）。
          </p>
        ) : null}
        <p className={model.receivableNo !== null ? "mt-2" : ""}>
          番号は残り、書類は無効として一覧に残ります。直すときは複製して発行し直します。
        </p>
        <div className="mt-3 flex flex-col gap-2">
          <FormField
            label="理由"
            htmlFor={`${id}-reason`}
            required
            error={dialog.error?.fieldErrors.reason}
          >
            <Textarea
              id={`${id}-reason`}
              value={reason}
              maxLength={500}
              onChange={(event) => {
                setReason(event.currentTarget.value);
                if (dialog.error?.fieldErrors.reason) dialog.setError(null);
              }}
            />
          </FormField>
          <Checkbox
            id={`${id}-copy`}
            label="複製して新しい下書きを作る"
            checked={copy}
            onChange={(event) => setCopy(event.currentTarget.checked)}
          />
        </div>
      </ConfirmDialog>
    </>
  );
}

/** 破棄 of a draft (18 §9.3): it leaves the list; back to the list after. */
function DiscardButton({ model }: { model: InvoiceOperationsModel }) {
  const router = useRouter();
  const toast = useToast();
  const dialog = useDialog();
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger! hover:text-danger!"
        onClick={dialog.show}
      >
        破棄
      </Button>
      <ConfirmDialog
        open={dialog.open}
        title="下書きを破棄します"
        confirmLabel="破棄"
        variant="danger"
        pending={dialog.pending}
        error={formLevelErrors(dialog.error, () => false).join(" / ") || null}
        onCancel={dialog.close}
        onConfirm={() =>
          dialog.run(
            () => discardInvoiceDraftAction(model.id),
            () => {
              toast("下書きを破棄しました");
              router.push("/invoices");
            },
          )
        }
      >
        <p>{model.name} は一覧から消え、元に戻せません。</p>
      </ConfirmDialog>
    </>
  );
}

/**
 * The operations of the detail (18 §9.3), by state: a draft 編集 / 発行 / 破棄; an issued document
 * its conversions, 送付済みにする, 複製 and 無効にする; a void one 複製. The page shows 入金を登録
 * (the sheet) before these for an invoice.
 */
function ResolveMailAttempt({
  model,
  attempt,
}: {
  model: InvoiceOperationsModel;
  attempt: NonNullable<InvoiceOperationsModel["mailAttempt"]>;
}) {
  const dialog = useDialog();
  const router = useRouter();
  const id = useId();
  const [outcome, setOutcome] = useState<"" | "sent" | "unsent">("");
  const [sentTo, setSentTo] = useState(model.partnerEmail ?? "");
  return (
    <>
      <Button size="sm" onClick={dialog.show}>
        送付結果を記録
      </Button>
      <ConfirmDialog
        open={dialog.open}
        title="確認した送付結果を記録します"
        confirmLabel="記録する"
        pending={dialog.pending}
        confirmDisabled={outcome === ""}
        error={dialog.error?.error ?? null}
        onCancel={dialog.close}
        onConfirm={() =>
          dialog.run(
            () =>
              resolveInvoiceMailAction(model.id, {
                key: attempt.key,
                sent: outcome === "sent",
                sentTo,
              }),
            () => router.refresh(),
          )
        }
      >
        <p className="mb-3">
          送付記録を確認できた場合、またはどの宛先にも届いていないと確認できた場合に記録してください。
        </p>
        <FormField label="確認した結果" htmlFor={id}>
          <select
            id={id}
            value={outcome}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setOutcome(value === "sent" || value === "unsent" ? value : "");
            }}
            className="h-9 rounded-lg border border-border bg-surface px-2 text-sm"
          >
            <option value="">選択してください</option>
            <option value="sent">送付を確認した</option>
            <option value="unsent">未送付を確認した</option>
          </select>
        </FormField>
        {outcome === "sent" ? (
          <div className="mt-3">
            <FormField label="送付先（任意）" htmlFor={`${id}-to`}>
              <Input
                id={`${id}-to`}
                maxLength={200}
                value={sentTo}
                onChange={(event) => setSentTo(event.currentTarget.value)}
              />
            </FormField>
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

export function InvoiceMailOperation({
  model,
  primary = false,
}: {
  model: InvoiceOperationsModel;
  primary?: boolean;
}) {
  if (model.mailAttempt) {
    return model.mailAttempt.canResolve ? (
      <ResolveMailAttempt model={model} attempt={model.mailAttempt} />
    ) : null;
  }
  return model.mail ? (
    <MailButton model={model} mail={model.mail} sent={model.sentAt !== null} primary={primary} />
  ) : null;
}

export function InvoiceMarkSentOperation({ model }: { model: InvoiceOperationsModel }) {
  return model.canSend && !model.mailAttempt ? <SendButton model={model} /> : null;
}

export function InvoiceOperations({ model }: { model: InvoiceOperationsModel }) {
  return (
    <>
      {model.canEdit ? (
        <ButtonLink href={editInvoiceHref(model.id, model.listQuery)} size="sm">
          編集する
        </ButtonLink>
      ) : null}
      {model.canCopy && model.docType === "payment_notice" ? (
        <CopySupplierNoticeButton id={model.id} list={model.listQuery} />
      ) : model.canCopy ? (
        <ButtonLink
          href={newInvoiceHref({ copy: model.id, list: model.listQuery })}
          size="sm"
          variant="ghost"
        >
          複製
        </ButtonLink>
      ) : null}
      {model.canMakeRecurring ? (
        <ButtonLink href={`/invoices/recurring/new?from=${model.id}`} size="sm" variant="ghost">
          この内容で定期請求を作る
        </ButtonLink>
      ) : null}
      {model.canVoid ? <VoidButton model={model} /> : null}
      {model.canDiscard ? <DiscardButton model={model} /> : null}
    </>
  );
}

export function UndoManualSendingButton({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        未送付に戻す
      </Button>
      <ConfirmDialog
        open={open}
        title="未送付に戻しますか"
        confirmLabel="未送付に戻す"
        pending={pending}
        error={error}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={() =>
          start(async () => {
            const result = await undoManualInvoiceSendingAction(id);
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setOpen(false);
            toast("未送付に戻しました");
            router.refresh();
          })
        }
      >
        郵送・手渡しの記録を取り消します。
      </ConfirmDialog>
    </>
  );
}
