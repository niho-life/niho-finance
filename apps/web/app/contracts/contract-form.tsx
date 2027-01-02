"use client";

import {
  CONTRACT_AMOUNT_UNIT_LABELS,
  CONTRACT_KIND_LABELS,
  CONTRACT_RENEWAL_LABELS,
  contractDeadline,
  sameTerms,
  settledAtEntry,
  type ContractAmountUnit,
  type ContractKind,
  type ContractRenewal,
  type ContractTerm,
} from "@niho-finance/db/contract-rules";
import { formatYenInput, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { PartnerPicker } from "@/components/partners/partner-picker";
import { Button, ButtonLink } from "@/components/ui/button";
import { describedBy, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { saveContractAction } from "./actions";
import { ContractFiles, type ContractFile } from "./contract-files";
import { dayWithWeekday } from "./view";

type Choice = { id: string; name: string };
export type ContractDraft = {
  id: string;
  revision: number;
  title: string;
  partnerId: string | null;
  counterparty: string;
  kind: ContractKind;
  agreedOn: CalendarDate | null;
  startsOn: CalendarDate | null;
  endsOn: CalendarDate | null;
  renewal: ContractRenewal;
  renewMonths: number | null;
  noticeValue: number | null;
  noticeUnit: "month" | "day" | null;
  amount: bigint | null;
  amountUnit: ContractAmountUnit | null;
  assigneeId: string | null;
  originalPlace: string | null;
  note: string | null;
  confirmedThrough: CalendarDate | null;
  endedOn: CalendarDate | null;
  files: readonly ContractFile[];
};

const SHOWN = new Set(
  "title partnerId counterparty kind agreedOn startsOn endsOn renewal renewMonths noticeValue noticeUnit amount amountUnit assigneeId originalPlace note documentId".split(
    " ",
  ),
);
const whole = (text: string) => (/^[1-9]\d{0,2}$/.test(text) ? Number(text) : null);

export function ContractForm({
  contract,
  partners,
  assignees,
  today,
}: {
  contract?: ContractDraft;
  partners: readonly Choice[];
  assignees: readonly Choice[];
  today: CalendarDate;
}) {
  const prefix = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState<ActionError | null>(null);
  const [files, setFiles] = useState<readonly ContractFile[]>(contract?.files ?? []);
  const [sending, setSending] = useState(false);
  const [title, setTitle] = useState(contract?.title ?? "");
  const [partnerId, setPartnerId] = useState(contract?.partnerId ?? "");
  const [name, setName] = useState(contract?.counterparty ?? "");
  const [renewal, setRenewal] = useState<ContractRenewal>(contract?.renewal ?? "auto");
  const [startsOn, setStartsOn] = useState<string>(contract?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState<string>(contract?.endsOn ?? "");
  const [months, setMonths] = useState(String(contract?.renewMonths ?? 12));
  const [notice, setNotice] = useState(contract?.noticeValue ? String(contract.noticeValue) : "");
  const [noticeUnit, setNoticeUnit] = useState<"month" | "day">(contract?.noticeUnit ?? "month");

  const errors = error?.fieldErrors ?? {};
  const field = (key: string) => `${prefix}-${key}`;
  const auto = renewal === "auto";
  const term: ContractTerm = {
    startsOn: isCalendarDate(startsOn) ? startsOn : null,
    endsOn: renewal !== "open" && isCalendarDate(endsOn) ? endsOn : null,
    renewal,
    renewMonths: auto ? whole(months) : null,
    noticeValue: auto ? whole(notice) : null,
    noticeUnit: auto && whole(notice) ? noticeUnit : null,
    confirmedThrough: contract?.confirmedThrough ?? null,
    endedOn: contract?.endedOn ?? null,
  };
  if (!contract || !sameTerms(contract, term)) term.confirmedThrough = settledAtEntry(term, today);
  const deadline = auto && !term.renewMonths ? null : contractDeadline(term, today).deadline;

  return (
    <form
      className="grid max-w-2xl gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        // A unit says nothing without its number.
        if (!data.get("amount")) data.delete("amountUnit");
        if (!data.get("noticeValue")) data.delete("noticeUnit");
        start(async () => {
          setError(null);
          const result = await saveContractAction(contract?.id ?? null, contract?.revision, data);
          if (!result.ok) {
            setError(result);
            return;
          }
          toast(contract ? "契約を保存しました" : "契約を登録しました");
          router.push(`/contracts/${result.data.id}`);
          router.refresh();
        });
      }}
    >
      <div>
        <ContractFiles
          files={files}
          onBusy={setSending}
          onAdd={(file) => {
            setFiles((list) => (list.some(({ id }) => id === file.id) ? list : [...list, file]));
            setTitle((text) =>
              text.trim() ? text : file.name.replace(/\.[^.]+$/, "").slice(0, 120),
            );
          }}
          onRemove={(id) => setFiles((list) => list.filter((file) => file.id !== id))}
        />
        {errors.documentId ? (
          <p role="alert" className="mt-1 text-[12px] font-bold text-danger">
            {errors.documentId}
          </p>
        ) : null}
      </div>
      <FormField label="件名" htmlFor={field("title")} error={errors.title} required>
        <Input
          id={field("title")}
          name="title"
          value={title}
          onChange={(event) => setTitle(event.currentTarget.value)}
          maxLength={120}
          required
          className="max-md:min-h-11"
          {...describedBy(field("title"), { error: errors.title })}
        />
      </FormField>
      <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <FormField
          label="相手"
          htmlFor={field("partner")}
          error={errors.counterparty ?? errors.partnerId}
          required
        >
          <PartnerPicker
            id={field("partner")}
            partners={partners.map((partner) => ({ ...partner, isActive: true }))}
            selectedId={partnerId}
            freeName={name}
            allowCreate={false}
            invalid={Boolean(errors.counterparty ?? errors.partnerId)}
            onNameChange={setName}
            onSelect={setPartnerId}
            onCreated={() => undefined}
          />
          <input type="hidden" name="partnerId" value={partnerId} />
          <input type="hidden" name="counterparty" value={partnerId ? "" : name.trim()} />
        </FormField>
        <FormField label="種類" htmlFor={field("kind")} error={errors.kind}>
          <Select
            id={field("kind")}
            name="kind"
            defaultValue={contract?.kind ?? "outsourcing"}
            className="max-md:min-h-11"
          >
            {Object.entries(CONTRACT_KIND_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
      </div>

      <fieldset className="grid gap-4">
        <legend className="mb-1 text-[12px] font-bold text-muted">更新</legend>
        <div className="grid grid-cols-3 rounded-lg bg-track p-0.5 sm:w-fit">
          {(Object.keys(CONTRACT_RENEWAL_LABELS) as ContractRenewal[]).map((key) => (
            <label
              key={key}
              className="flex min-h-11 cursor-pointer items-center justify-center rounded-md px-3 text-sm font-bold whitespace-nowrap text-muted hover:text-text has-checked:bg-surface has-checked:text-text has-focus-visible:outline-2 has-focus-visible:outline-primary md:min-h-9"
            >
              <input
                type="radio"
                name="renewal"
                value={key}
                checked={renewal === key}
                onChange={() => setRenewal(key)}
                className="sr-only"
              />
              {CONTRACT_RENEWAL_LABELS[key]}
            </label>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField label="始まり" htmlFor={field("startsOn")} error={errors.startsOn}>
            <Input
              id={field("startsOn")}
              name="startsOn"
              type="date"
              value={startsOn}
              onChange={(event) => setStartsOn(event.currentTarget.value)}
              className="max-md:min-h-11"
            />
          </FormField>
          {renewal === "open" ? null : (
            <FormField label="終わり" htmlFor={field("endsOn")} error={errors.endsOn} required>
              <Input
                id={field("endsOn")}
                name="endsOn"
                type="date"
                value={endsOn}
                onChange={(event) => setEndsOn(event.currentTarget.value)}
                required
                className="max-md:min-h-11"
              />
            </FormField>
          )}
          <FormField label="締結日" htmlFor={field("agreedOn")} error={errors.agreedOn}>
            <Input
              id={field("agreedOn")}
              name="agreedOn"
              type="date"
              defaultValue={contract?.agreedOn ?? ""}
              className="max-md:min-h-11"
            />
          </FormField>
        </div>
        {renewal === "auto" ? (
          <div className="flex flex-wrap gap-x-8 gap-y-4">
            <FormField
              label="更新の期間"
              htmlFor={field("renewMonths")}
              error={errors.renewMonths}
              required
            >
              <span className="flex items-center gap-2 text-sm">
                <Input
                  id={field("renewMonths")}
                  name="renewMonths"
                  inputMode="numeric"
                  value={months}
                  onChange={(event) => setMonths(event.currentTarget.value)}
                  maxLength={3}
                  required
                  className="num w-16 text-right max-md:min-h-11"
                />
                か月
              </span>
            </FormField>
            <FormField
              label="解約の申し出"
              htmlFor={field("noticeValue")}
              error={errors.noticeValue ?? errors.noticeUnit}
            >
              <span className="flex items-center gap-2 text-sm">
                <Input
                  id={field("noticeValue")}
                  name="noticeValue"
                  inputMode="numeric"
                  value={notice}
                  onChange={(event) => setNotice(event.currentTarget.value)}
                  maxLength={3}
                  className="num w-16 text-right max-md:min-h-11"
                />
                <Select
                  name="noticeUnit"
                  aria-label="申し出の単位"
                  value={noticeUnit}
                  onChange={(event) =>
                    setNoticeUnit(event.currentTarget.value === "day" ? "day" : "month")
                  }
                  className="w-28 max-md:min-h-11"
                >
                  <option value="month">か月前</option>
                  <option value="day">日前</option>
                </Select>
                まで
              </span>
            </FormField>
          </div>
        ) : null}
        <p aria-live="polite" className="text-sm empty:hidden">
          {deadline ? (
            <>
              <span className="text-muted">次の期限</span>{" "}
              <strong className="num">{dayWithWeekday(deadline)}</strong>
            </>
          ) : null}
        </p>
      </fieldset>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormField label="金額（円）" htmlFor={field("amount")} error={errors.amount}>
          <div className="flex gap-2">
            <MoneyInput
              id={field("amount")}
              name="amount"
              defaultValue={
                contract?.amount === null || contract?.amount === undefined
                  ? ""
                  : formatYenInput(contract.amount)
              }
              className="min-w-0 flex-1 max-md:min-h-11"
            />
            <Select
              name="amountUnit"
              aria-label="金額の単位"
              defaultValue={contract?.amountUnit ?? "month"}
              className="w-24 max-md:min-h-11"
            >
              {Object.entries(CONTRACT_AMOUNT_UNIT_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
        </FormField>
        <FormField label="担当" htmlFor={field("assigneeId")} error={errors.assigneeId}>
          <Select
            id={field("assigneeId")}
            name="assigneeId"
            defaultValue={contract?.assigneeId ?? ""}
            className="max-md:min-h-11"
          >
            <option value="">なし</option>
            {assignees.map(({ id, name: label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      <FormField label="原本の場所" htmlFor={field("originalPlace")} error={errors.originalPlace}>
        <Input
          id={field("originalPlace")}
          name="originalPlace"
          defaultValue={contract?.originalPlace ?? ""}
          maxLength={120}
          className="max-md:min-h-11"
        />
      </FormField>
      <FormField label="メモ" htmlFor={field("note")} error={errors.note}>
        <Textarea
          id={field("note")}
          name="note"
          defaultValue={contract?.note ?? ""}
          maxLength={2000}
        />
      </FormField>

      {formLevelErrors(error, (key) => SHOWN.has(key)).map((message) => (
        <p key={message} role="alert" className="text-sm font-bold text-danger">
          {message}
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={pending || sending}
          className="max-md:min-h-11"
        >
          {contract ? "保存する" : "登録する"}
        </Button>
        {contract ? (
          <ButtonLink
            variant="ghost"
            href={`/contracts/${contract.id}`}
            className="max-md:min-h-11"
          >
            戻る
          </ButtonLink>
        ) : null}
      </div>
    </form>
  );
}
