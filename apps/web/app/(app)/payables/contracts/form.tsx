"use client";
import { PartnerPicker } from "@/components/partners/partner-picker";
import { Uploader } from "../../documents/_components/uploader";

import {
  offersTaxCategory,
  parseCalendarDate,
  servicePeriodEnd,
  taxCategoryCodeOn,
} from "@niho-finance/ledger";
import {
  createContext,
  useContext,
  useId,
  useState,
  useTransition,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Checkbox, describedBy, FormField, Input, Select } from "@/components/ui/form";
import type { ActionResult } from "@/lib/action-types";
import { writeContract, type ContractOperation } from "./actions";

import { compensationLabels, feeLabels } from "./labels";

export type Option = {
  id: string;
  label: string;
  date?: string;
  email?: boolean;
  partnerId?: string | null;
  contract?: boolean;
};
export type InvoiceOption = Option & { evidenceRate: number | null };
export type ContractPartner = Option & {
  closingDay: number;
  dueMonths: number;
  dueDay: number;
  withholdingKind: string | null;
  isIndividual: boolean | null;
};
export type Conditions = {
  work?: string;
  rate?: string;
  receiptDay?: number;
  receiptPlace?: string | null;
  inspectionRequired?: boolean;
  inspectionCondition?: string | null;
  closingDay?: number;
  dueMonths?: number;
  dueDay?: number;
  feeKind?: string;
};

const DueDayError = createContext<string | undefined>(undefined);

export function ContractForm({
  id = "",
  operation,
  label,
  children,
  primary = false,
}: {
  id?: string;
  operation: ContractOperation;
  label: string;
  children: ReactNode;
  primary?: boolean;
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const error = result?.ok === false ? result : null;
  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const values = new FormData(event.currentTarget);
        startTransition(async () => setResult(await writeContract(operation, id, values)));
      }}
    >
      <DueDayError.Provider value={error?.fieldErrors.dueDay}>{children}</DueDayError.Provider>
      {error && !error.fieldErrors.dueDay ? (
        <p className="text-sm text-danger" role="alert">
          {error.error}
        </p>
      ) : null}
      {result?.ok ? (
        <p className="text-sm text-success" role="status">
          記録しました
        </p>
      ) : null}
      <div>
        <Button
          type="submit"
          disabled={pending}
          variant={primary ? "primary" : "secondary"}
          size="sm"
        >
          {pending ? "保存中…" : label}
        </Button>
      </div>
    </form>
  );
}

export function TextField({ label, ...props }: ComponentProps<typeof Input> & { label: string }) {
  const id = useId();
  const dueDayError = useContext(DueDayError);
  const error = props.name === "dueDay" ? dueDayError : undefined;
  return (
    <FormField label={label} htmlFor={id} required={props.required} error={error}>
      <Input id={id} {...describedBy(id, { error })} {...props} />
    </FormField>
  );
}

export function Choice({
  label,
  options,
  placeholder,
  ...props
}: ComponentProps<typeof Select> & {
  label: string;
  options: readonly Option[];
  placeholder?: string;
}) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id} required={props.required}>
      <Select id={id} {...props}>
        {placeholder === undefined ? null : <option value="">{placeholder}</option>}
        {options.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

const Receipt = createContext<{
  date: string;
  setDate: (date: string) => void;
  evidenceRate: number | null;
  setEvidenceRate: (rate: number | null) => void;
}>({
  date: "",
  setDate: () => undefined,
  evidenceRate: null,
  setEvidenceRate: () => undefined,
});

/** 受領日, 請求書 and 税区分 of 受領を記録: the first two decide the default of the last (02 §3). */
export function ReceiptScope({ today, children }: { today: string; children: ReactNode }) {
  const [date, setDate] = useState(today);
  const [evidenceRate, setEvidenceRate] = useState<number | null>(null);
  return (
    <Receipt.Provider value={{ date, setDate, evidenceRate, setEvidenceRate }}>
      {children}
    </Receipt.Provider>
  );
}

export function ReceiptInvoiceField({ invoices }: { invoices: readonly InvoiceOption[] }) {
  const { setEvidenceRate } = useContext(Receipt);
  return (
    <Choice
      name="documentId"
      label="受領した請求書"
      options={invoices}
      placeholder="選んでください"
      onChange={(event) =>
        setEvidenceRate(
          invoices.find(({ id }) => id === event.currentTarget.value)?.evidenceRate ?? null,
        )
      }
      required
    />
  );
}

export function ReceiptDateField({ max }: { max: string }) {
  const { date, setDate } = useContext(Receipt);
  return (
    <TextField
      name="receivedOn"
      label="実際の受領日"
      type="date"
      value={date}
      onChange={(event) => setDate(event.currentTarget.value)}
      max={max}
      required
    />
  );
}

export function ReceiptTaxField({
  defaultCode,
  accountCode,
  taxes,
}: {
  defaultCode: string;
  /** The partner's account, which the receipt is booked to. */
  accountCode: string | null;
  taxes: readonly Option[];
}) {
  const { date, evidenceRate } = useContext(Receipt);
  const [chosen, setChosen] = useState<string | null>(null);
  const value =
    chosen ??
    taxCategoryCodeOn(defaultCode, { date, origin: "default", accountCode, evidenceRate });
  return (
    <Choice
      name="taxCategoryCode"
      label="税区分"
      value={value}
      onChange={(event) => setChosen(event.currentTarget.value)}
      options={taxes.filter(({ id }) => offersTaxCategory(id, date, value))}
      required
    />
  );
}

export function ContractConditions({
  values = {},
  closed = false,
  showFee = true,
}: {
  values?: Conditions;
  closed?: boolean;
  showFee?: boolean;
}) {
  const dueDayError = useContext(DueDayError);
  const content = (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField
        name="receiptDay"
        label="受領する日"
        type="number"
        min={1}
        max={31}
        defaultValue={values.receiptDay ?? 31}
      />
      <TextField
        name="receiptPlace"
        label="受領の場所"
        defaultValue={values.receiptPlace ?? ""}
        maxLength={300}
      />
      <TextField
        name="closingDay"
        label="締め日"
        type="number"
        min={1}
        max={31}
        defaultValue={values.closingDay ?? 31}
      />
      <TextField
        name="dueMonths"
        label="締め日から何か月後に支払うか"
        type="number"
        min={0}
        max={3}
        defaultValue={values.dueMonths ?? 1}
      />
      <TextField
        name="dueDay"
        label="支払日（31 は月末）"
        type="number"
        min={1}
        max={31}
        defaultValue={values.dueDay ?? 31}
      />
      {showFee && (
        <Choice
          name="feeKind"
          label="報酬の種類"
          defaultValue={values.feeKind ?? "unknown"}
          options={Object.entries(feeLabels).map(([id, label]) => ({ id, label }))}
        />
      )}
      <Checkbox
        name="inspectionRequired"
        label="受領後に検査する"
        defaultChecked={values.inspectionRequired}
      />
      <TextField
        name="inspectionCondition"
        label="検査を終える日の決め方"
        defaultValue={values.inspectionCondition ?? ""}
        maxLength={500}
      />
    </div>
  );
  return closed ? (
    <details className="rounded-md border border-border p-3" open={dueDayError ? true : undefined}>
      <summary className="cursor-pointer text-sm font-bold">そのほかの条件</summary>
      <div className="mt-3">{content}</div>
    </details>
  ) : (
    content
  );
}

export function NewContractForm({
  today,
  partners,
  documents,
  renewal,
}: {
  today: string;
  partners: ContractPartner[];
  documents: Option[];
  renewal?: { id: string; partnerId: string; beginsOn: string; terms: Conditions };
}) {
  const [added, setAdded] = useState<ContractPartner[]>([]);
  const [legal, setLegal] = useState("");
  const [partnerId, setPartnerId] = useState(renewal?.partnerId ?? "");
  const [startsOn, setStartsOn] = useState(renewal?.beginsOn ?? `${today.slice(0, 7)}-01`);
  const [endsOn, setEndsOn] = useState(servicePeriodEnd(parseCalendarDate(startsOn), 6) as string);
  const options = [...partners, ...added];
  const partner = options.find((item) => item.id === partnerId);
  const individual = partner?.isIndividual ?? legal === "individual";
  const terms = renewal?.terms ?? { ...partner, feeKind: partner?.withholdingKind ?? undefined };
  return (
    <ContractForm operation="create" label="契約を登録" primary>
      {renewal ? <input name="renewedFromId" type="hidden" value={renewal.id} /> : null}
      {renewal ? (
        <Choice
          name="partnerId"
          label="取引先"
          options={partners.filter((item) => item.id === partnerId)}
          value={partnerId}
          required
        />
      ) : (
        <FormField label="取引先" htmlFor="contract-partner" required>
          <PartnerPicker
            id="contract-partner"
            kind="vendor"
            selectedId={partnerId}
            partners={options.map((p) => ({ ...p, name: p.label, isActive: true }))}
            onSelect={(id) => {
              setPartnerId(id);
              setLegal("");
            }}
            onCreated={(created) => {
              setAdded([
                ...added,
                {
                  id: created.id,
                  label: created.name,
                  closingDay: 31,
                  dueMonths: 1,
                  dueDay: 31,
                  isIndividual: null,
                  withholdingKind: "unknown",
                },
              ]);
              setPartnerId(created.id);
              setLegal("");
            }}
          />
          <input type="hidden" name="partnerId" value={partnerId} />
        </FormField>
      )}
      {partner?.isIndividual === null && (
        <Choice
          name="isIndividual"
          label="法人・個人"
          required
          placeholder="選んでください"
          value={legal}
          onChange={(event) => setLegal(event.target.value)}
          options={[
            { id: "company", label: "法人" },
            { id: "individual", label: "個人" },
          ]}
        />
      )}
      <TextField
        name="work"
        label="業務の内容"
        defaultValue={terms.work}
        maxLength={2000}
        required
      />
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <TextField
          name="startsOn"
          type="date"
          label="開始日"
          value={startsOn}
          required
          onChange={(event) => {
            const date = event.target.value;
            setStartsOn(date);
            if (date) setEndsOn(servicePeriodEnd(parseCalendarDate(date), 6));
          }}
        />
        <TextField
          name="endsOn"
          type="date"
          label="終了日"
          value={endsOn}
          required
          onChange={(event) => setEndsOn(event.target.value)}
        />
        <TextField
          name="rate"
          type="text"
          inputMode="numeric"
          label="報酬（円）"
          defaultValue={terms.rate}
          required
        />
        <Choice
          name="compensationKind"
          label="報酬の決め方"
          defaultValue="monthly"
          options={Object.entries(compensationLabels).map(([id, label]) => ({ id, label }))}
        />
      </div>
      <ContractDocument key={partnerId} partnerId={partnerId} documents={documents} later />
      {individual && (
        <Choice
          key={"fee-" + partnerId}
          name="feeKind"
          label="報酬の種類"
          defaultValue={terms.feeKind ?? "unknown"}
          options={Object.entries(feeLabels).map(([id, label]) => ({ id, label }))}
        />
      )}
      <ContractConditions key={"terms-" + partnerId} values={terms} closed showFee={false} />
    </ContractForm>
  );
}

export function ContractEditSheet({
  id,
  values,
  showFee,
}: {
  id: string;
  values: Conditions;
  showFee: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        契約を直す
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="契約を直す">
        <ContractForm id={id} operation="conditions" label="保存" primary>
          <TextField
            name="work"
            label="業務の内容"
            defaultValue={values.work}
            maxLength={2000}
            required
          />
          <TextField
            name="rate"
            label="報酬（円）"
            defaultValue={values.rate}
            inputMode="numeric"
            required
          />
          <ContractConditions values={values} showFee={showFee} />
        </ContractForm>
      </Sheet>
    </>
  );
}

const renewalChoices = [
  { id: "undecided", label: "未定" },
  { id: "renew", label: "更新する" },
  { id: "end", label: "更新しない" },
] as const;

export function ContractRenewalPicker({ id, value }: { id: string; value: string }) {
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  return (
    <>
      <div
        role="group"
        aria-label="更新"
        className="flex w-fit max-w-full flex-wrap gap-px overflow-hidden rounded-md border border-border"
      >
        {renewalChoices.map((choice) => (
          <button
            key={choice.id}
            type="button"
            aria-pressed={value === choice.id}
            disabled={pending}
            className="min-h-10 px-3 text-sm font-semibold aria-pressed:bg-track aria-pressed:text-primary"
            onClick={() => {
              if (value === choice.id) return;
              const form = new FormData();
              form.set("renewal", choice.id);
              startTransition(async () => {
                const result = await writeContract("renewal", id, form);
                setError(result.ok ? "" : result.error);
              });
            }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}

function ContractDocument({
  partnerId,
  documents,
  later = false,
}: {
  partnerId: string;
  documents: Option[];
  later?: boolean;
}) {
  const rank = (doc: Option) =>
    (partnerId && doc.partnerId === partnerId ? 0 : 2) + (doc.contract ? 0 : 1);
  const [mode, setMode] = useState(documents.some((doc) => rank(doc) === 0) ? "select" : "upload");
  const [uploaded, setUploaded] = useState("");
  const choices = [
    { id: "upload", label: "この画面で預ける" },
    { id: "select", label: "預けた証憑から選ぶ" },
  ];
  if (later) choices.push({ id: "later", label: "あとで登録する" });
  return (
    <>
      <Choice
        label="契約書"
        value={mode}
        options={choices}
        onChange={(event) => setMode(event.target.value)}
      />
      {mode === "upload" && (
        <>
          <Uploader
            stay
            kind="contract"
            onDiscarded={(id) => {
              if (uploaded === id) setUploaded("");
            }}
            onSaved={({ saved, duplicates }) => setUploaded(saved[0] ?? duplicates[0] ?? "")}
          />
          <input type="hidden" name="contractDocumentId" value={uploaded} />
        </>
      )}
      {mode === "select" && (
        <Choice
          name="contractDocumentId"
          label="契約書の証憑"
          required
          placeholder="選んでください"
          options={[...documents].sort((a, b) => rank(a) - rank(b))}
        />
      )}
      {mode === "upload" && !uploaded && <input type="hidden" name="needsDocument" value="yes" />}
    </>
  );
}

export function AttachContractDocument({
  id,
  partnerId,
  documents,
}: {
  id: string;
  partnerId: string;
  documents: Option[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span>契約書 未登録</span>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        契約書を登録
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="契約書を登録">
        <ContractForm id={id} operation="attach" label="契約書を登録">
          <ContractDocument partnerId={partnerId} documents={documents} />
        </ContractForm>
      </Sheet>
    </>
  );
}

export function NoticeFields({ today, documents }: { today: string; documents: Option[] }) {
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState("書面");
  return (
    <>
      <TextField
        name="recordedOn"
        label="通知した日"
        type="date"
        value={date}
        onChange={(event) => setDate(event.target.value)}
        max={today}
        required
      />
      <Choice
        name="method"
        label="方法"
        options={["書面", "電子メール", "FAX", "その他の電子的方法"].map((label) => ({
          id: label,
          label,
        }))}
        value={method}
        onChange={(event) => setMethod(event.target.value)}
        required
      />
      <Choice
        name="documentId"
        label="通知の証憑"
        options={documents}
        placeholder="選んでください"
        required
        onChange={(event) => {
          const doc = documents.find((d) => d.id === event.target.value);
          if (doc?.date) {
            setDate(doc.date);
            if (doc.email) setMethod("電子メール");
          }
        }}
      />
    </>
  );
}
