"use client";
import { PartnerPicker } from "@/components/partners/partner-picker";

import {
  FEE_TREATMENT_LABELS,
  FEE_WITHHOLDING_KINDS,
  calculateFeeWithholding,
  parseYenInput,
} from "@niho-finance/ledger";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";
import { InfoButton } from "@/components/ui/info-button";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { formatAmountDisplay } from "@/lib/format";
import { Sheet } from "@/components/ui/sheet";
import { PreapprovalReminder } from "../preapprovals/reference";
import { useToast } from "@/components/ui/toast";
import {
  decidePaymentRequestAction,
  savePaymentRequestAction,
  uploadPaymentRequestInvoiceAction,
} from "./actions";

function ErrorMessage({ message }: { message: string }) {
  const link = message.match(/ (\/me\/payment-requests\/[A-Z0-9]+)$/);
  return message ? (
    <p role="alert" className="break-words text-sm text-danger">
      {link ? (
        <>
          {message.slice(0, link.index)}{" "}
          <Link href={link[1]!} className="underline">
            依頼を開く
          </Link>
        </>
      ) : (
        message
      )}
    </p>
  ) : null;
}

export function PaymentRequestSheet({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <Sheet
      open
      title={
        <>
          支払依頼を申請
          <InfoButton label="支払依頼">承認されたら、取引先への支払を依頼できます。</InfoButton>
        </>
      }
      description="取引先への支払を頼みます"
      onClose={() => router.replace("/me/expenses", { scroll: false })}
    >
      {children}
    </Sheet>
  );
}

export function PaymentInvoiceUpload({
  preapprovalId,
}: { preapprovalId?: string | undefined } = {}) {
  const id = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  return (
    <form
      className="grid max-w-lg gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await uploadPaymentRequestInvoiceAction(values);
          if (!result.ok) setMessage(result.error);
          else
            router.push(
              `/me/payment-requests/${result.data.id}${result.data.manual ? "?read=manual" : ""}`,
            );
        });
      }}
    >
      {preapprovalId ? <input type="hidden" name="preapprovalId" value={preapprovalId} /> : null}
      <FormField label="請求書（写真・PDF）" htmlFor={id} required>
        <Input
          id={id}
          name="invoice"
          type="file"
          accept="application/pdf,image/*"
          className="max-w-full"
          required
        />
      </FormField>
      <ErrorMessage message={message} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "請求書を読み取り中…" : "請求書を添える"}
        </Button>
      </div>
    </form>
  );
}

function LegalType({
  id,
  value,
  setValue,
}: {
  id: string;
  value: string;
  setValue: (value: string) => void;
}) {
  return (
    <FormField label="法人・個人" htmlFor={id} required>
      <Select
        id={id}
        name="isIndividual"
        value={value}
        required
        onChange={(event) => setValue(event.target.value)}
      >
        <option value="">選んでください</option>
        <option value="company">法人</option>
        <option value="individual">個人</option>
      </Select>
    </FormField>
  );
}

type Option = {
  id: string;
  name: string;
  isIndividual: boolean | null;
  withholdingKind: string | null;
};
type Values = {
  partnerId: string;
  partnerName: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  amount: string;
  description: string;
};

export function PaymentRequestEdit({
  id,
  values,
  partners,
  approvalStatus,
  skipped,
  threshold,
  today,
}: {
  id: string;
  values: Values;
  partners: Option[];
  approvalStatus: string;
  skipped: boolean;
  threshold: bigint | null;
  today: string;
}) {
  const key = useId();
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(values.partnerName);
  const [legal, setLegal] = useState("");
  const [partnerId, setPartnerId] = useState(values.partnerId);
  const [amount, setAmount] = useState(values.amount);
  const partner = partners.find((item) => item.id === partnerId);
  const feeKind = partner?.isIndividual
    ? FEE_WITHHOLDING_KINDS.find((kind) => kind === partner.withholdingKind)
    : undefined;
  const gross = parseYenInput(amount);
  const withheld = feeKind && gross !== null ? calculateFeeWithholding(feeKind, gross) : null;
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = event.nativeEvent.submitter;
        const submit = submitter?.getAttribute("value") === "submit";
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await savePaymentRequestAction(id, submit, form);
          if (!result.ok) setMessage(result.error);
          else if (submit) router.push("/me/expenses");
          else {
            setMessage("");
            toast("下書きを保存しました");
          }
        });
      }}
    >
      <FormField label="支払先" htmlFor={`${key}-partner`} required>
        <PartnerPicker
          id={`${key}-partner`}
          partners={partners.map((p) => ({ ...p, isActive: true }))}
          selectedId={partnerId}
          allowCreate={false}
          freeName={name}
          onNameChange={setName}
          onSelect={(id) => {
            setPartnerId(id);
            setLegal("");
          }}
          onCreated={() => {}}
        />
        <input type="hidden" name="partnerId" value={partnerId} />
        <input type="hidden" name="partnerName" value={name} />
      </FormField>
      {skipped && !partnerId && name.trim() ? (
        <LegalType id={key + "-legal"} value={legal} setValue={setLegal} />
      ) : null}
      {feeKind ? (
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt>源泉徴収</dt>
          <dd>{FEE_TREATMENT_LABELS[feeKind]}</dd>
          {withheld !== null ? (
            <>
              <dt>源泉所得税（概算）</dt>
              <dd>{formatAmountDisplay(withheld)} 円</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <FormField label="内容" htmlFor={`${key}-description`} required>
        <Textarea
          id={`${key}-description`}
          name="description"
          defaultValue={values.description}
          required
          maxLength={200}
        />
      </FormField>
      <div className="grid grid-cols-2 gap-3">
        <FormField label="金額（円）" htmlFor={`${key}-amount`} required>
          <Input
            id={`${key}-amount`}
            name="amount"
            inputMode="numeric"
            value={amount}
            onChange={(event) => setAmount(event.currentTarget.value)}
            required
          />
        </FormField>
        <FormField label="支払の期日" htmlFor={`${key}-due`}>
          <Input
            id={`${key}-due`}
            type="date"
            name="dueDate"
            className="min-w-0"
            defaultValue={values.dueDate}
          />
        </FormField>
      </div>
      <details open={!values.invoiceDate} className="text-sm">
        <summary className="cursor-pointer text-muted">請求書番号・受領日</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <FormField label="請求書番号" htmlFor={`${key}-invoice`}>
            <Input
              id={`${key}-invoice`}
              name="invoiceNumber"
              defaultValue={values.invoiceNumber}
              maxLength={100}
            />
          </FormField>
          <FormField label="受領日" htmlFor={`${key}-date`} required>
            <Input
              id={`${key}-date`}
              type="date"
              name="invoiceDate"
              defaultValue={values.invoiceDate}
              max={today}
              required
              onInvalid={(event) => {
                const details = event.currentTarget.closest("details");
                if (details) details.open = true;
              }}
            />
          </FormField>
        </div>
      </details>
      <p className="text-sm text-muted">{approvalStatus}</p>
      <PreapprovalReminder amount={amount} threshold={threshold} />
      <ErrorMessage message={message} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="submit"
          value="submit"
          variant="primary"
          disabled={pending || approvalStatus === "承認者 未設定"}
        >
          支払依頼を申請する
        </Button>
        <Button type="submit" value="draft" formNoValidate variant="secondary" disabled={pending}>
          下書きを保存
        </Button>
      </div>
    </form>
  );
}

export function PaymentRequestDecision({
  id,
  approver,
  canCancel,
  fromActions,
  choices,
  name,
}: {
  id: string;
  approver: boolean;
  canCancel: boolean;
  fromActions?: boolean;
  name: string;
  choices: {
    suggestedId: string;
    partners: { id: string; name: string; isIndividual: boolean | null; fee: boolean }[];
  } | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const key = useId();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState("");
  const [reason, setReason] = useState("");
  const [partnerId, setPartnerId] = useState(choices?.suggestedId ?? "");
  const [legal, setLegal] = useState("");
  const partner = choices?.partners.find((p) => p.id === partnerId);
  const needsLegal = choices && (!partner || (partner.isIndividual === null && partner.fee));
  const run = (command: string) => {
    startTransition(async () => {
      const result = await decidePaymentRequestAction(
        id,
        command,
        reason,
        choices
          ? { partnerId, isIndividual: needsLegal ? legal === "individual" : undefined }
          : undefined,
      );
      setMessage(result.ok ? "" : result.error);
      if (result.ok) {
        setReason("");
        if (fromActions && (command === "approve" || command === "return")) {
          toast(command === "approve" ? "承認しました" : "差し戻しました");
          router.push("/actions?category=payment");
        }
      }
    });
  };
  return (
    <section className="mt-5 grid max-w-lg gap-3 border-t border-border pt-4">
      {choices && (
        <FormField label="取引先" htmlFor={key + "-partner"} required>
          <Select
            id={key + "-partner"}
            value={partnerId}
            onChange={(event) => {
              setPartnerId(event.target.value);
              setLegal("");
            }}
          >
            <option value="">「{name}」を新しく登録する</option>
            {choices.partners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      {needsLegal && <LegalType id={key + "-legal"} value={legal} setValue={setLegal} />}
      <FormField label="差戻し・却下・取消の理由" htmlFor={key}>
        <Input
          id={key}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.currentTarget.value)}
        />
      </FormField>
      <ErrorMessage message={message} />
      <div className="flex flex-wrap gap-2">
        {approver ? (
          <>
            <Button
              size="sm"
              disabled={pending || Boolean(needsLegal && !legal)}
              onClick={() => run("approve")}
            >
              承認する
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={pending || !reason.trim()}
              onClick={() => run("return")}
            >
              差し戻す
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={pending || !reason.trim()}
              onClick={() => run("reject")}
            >
              却下する
            </Button>
          </>
        ) : null}
        {canCancel ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending || !reason.trim()}
            onClick={() => run("void")}
          >
            取り消す
          </Button>
        ) : null}
      </div>
    </section>
  );
}
