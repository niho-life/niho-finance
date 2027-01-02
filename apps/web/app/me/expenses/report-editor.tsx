"use client";

import {
  useMemo,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  distanceAmount,
  EXPENSE_TAX_RATES,
  expenseNeedsRegistration,
  expenseTaxRate,
  expenseTaxRateOn,
  expenseTaxRateProblem,
  offersTaxCategory,
  parseTenths,
  tenthsText,
  expenseLineDetails,
  invoiceRegistrationNumberProblem,
  normalizeInvoiceRegistrationNumber,
} from "@niho-finance/ledger";
import type { ExpenseDistance, ExpenseReportLine, ExpenseTransport } from "@niho-finance/db";
import { InfoButton } from "@/components/ui/info-button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ReadingSummary } from "@/lib/documents/reading-wait";
import { useReadingStates } from "@/lib/documents/use-reading-states";
import {
  ReceiptPicker,
  uploadReceipt,
  receiptValues,
  type ReceiptField,
  type ReceiptUpload,
} from "./receipt-fields";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { useSubmitErrors } from "@/components/ui/modal-dialog";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDate } from "@/lib/format";
import {
  PreapprovalReminder,
  PreapprovalSummary,
  type PreapprovalReference,
} from "../preapprovals/reference";
import { ApplicationCloseGuard } from "./application-sheet";
import { expenseReportAction, saveExpenseReportAction, submitCardReceiptAction } from "./actions";

type EditorLine = Omit<ExpenseReportLine, "spentOn"> & {
  spentOn: string;
  key: number;
  receipt?: File;
  upload?: Promise<ReceiptUpload>;
  uploaded?: ReceiptUpload;
  touched?: Partial<Record<ReceiptField, boolean>>;
  applied?: string;
};

export function missingExpenseEvidenceCount(
  lines: readonly { documentId?: string | null; receipt?: File; distance?: unknown }[],
) {
  return lines.filter((item) => !item.documentId && !item.receipt && !item.distance).length;
}

interface Kind {
  id: string;
  name: string;
  description: string | null;
  available: boolean;
  transportDefault?: boolean;
  unitPriceTenths: number | null;
  /** With the account: what decides the rate on a date (02 §3). */
  taxCategoryCode: string;
  accountCode: string;
  exception?: string | null;
}

const RATE_LABELS: Record<(typeof EXPENSE_TAX_RATES)[number], string> = {
  "10": "10%",
  "8": "8%（軽減）",
  "1": "1%（飲食料品）",
};

const FOOD_RATES = ["8", "1"] as const;

/** The rate of food that stands beside 10% on a receipt of this date. */
function foodRateOn(spentOn: string): (typeof FOOD_RATES)[number] {
  return expenseTaxRateOn({ taxCategoryCode: "purchase_8r" }, spentOn) === "1" ? "1" : "8";
}

/** A rate still at the kind's default follows the date; one chosen or read from the receipt stays. */
function rateOnDate(
  line: EditorLine,
  type: Kind | undefined,
  spentOn: string,
  read: string | undefined,
): EditorLine["taxRate"] {
  return type &&
    !line.touched?.taxRate &&
    !read &&
    line.taxRate === expenseTaxRateOn(type, line.spentOn)
    ? expenseTaxRateOn(type, spentOn)
    : line.taxRate;
}

/** `parts`: the other lines of the same purchase, which count toward the limit of an exception. */
function needsRegistration(
  type: Kind,
  line: Pick<EditorLine, "transport" | "amount" | "taxRate">,
  parts: { amount: string }[] = [],
) {
  return (
    !type.unitPriceTenths &&
    expenseNeedsRegistration({
      taxRate: line.taxRate ?? expenseTaxRate(type.taxCategoryCode),
      exception: line.transport ? "public_transport" : type.exception,
      amount: [line, ...parts].reduce(
        (sum, { amount }) => sum + (/^\d+$/.test(amount) ? BigInt(amount) : 0n),
        0n,
      ),
    })
  );
}

function sameReceipt(left: EditorLine, right: EditorLine) {
  return left.upload
    ? left.upload === right.upload
    : Boolean(left.documentId) && left.documentId === right.documentId;
}

function samePurchase(left: EditorLine, right: EditorLine) {
  return (
    sameReceipt(left, right) &&
    left.spentOn === right.spentOn &&
    !left.transport &&
    !right.transport
  );
}

const EMPTY_TRANSPORT: ExpenseTransport = {
  departure: "",
  arrival: "",
  direction: "round_trip",
  purpose: "",
  oneWayFare: "",
};

const yen = (amount: bigint) => amount.toLocaleString("ja-JP");

function distanceText(distance: ExpenseDistance): string {
  return distance.distanceTenths ? distanceAmount(distance).toString() : "";
}

function fareText(transport: ExpenseTransport): string {
  if (!/^[1-9][0-9]{0,8}$/.test(transport.oneWayFare)) return "";
  return (
    BigInt(transport.oneWayFare) * (transport.direction === "round_trip" ? 2n : 1n)
  ).toString();
}

export function ReportEditor({
  deals,
  today,
  types,
  report,
  copy,
  postingTaxes = [],
  claimants,
  claimantId,
  recent = [],
  preferredItemId,
  sheet = false,
  approvalContext,
  source = null,
  threshold = null,
  allowSubmit = !report,
  showAccountingFields = false,
  closedPeriods = [],
  cardAvailable = false,
  cardOnly = false,
  autoRead = false,
  savedPhotos = {},
  savedNames = {},
}: {
  today: string;
  deals?: { id: string; title: string; customer: string }[] | null;
  cardAvailable?: boolean;
  cardOnly?: boolean;
  autoRead?: boolean;
  savedPhotos?: Record<string, string>;
  savedNames?: Record<string, string>;
  types: Kind[];
  copy?: { title: string; lines: ExpenseReportLine[] } | null;
  postingTaxes?: {
    selected?: { name: string } | undefined;
    options: { code: string; name: string }[];
  }[];
  report?: { id: string; title: string; comment: string | null; lines: ExpenseReportLine[] };
  claimants?: { id: string; name: string }[];
  claimantId?: string;
  recent?: ExpenseTransport[];
  preferredItemId?: string;
  sheet?: boolean;
  approvalContext?: string | undefined;
  source?: PreapprovalReference | null;
  threshold?: bigint | null;
  allowSubmit?: boolean;
  showAccountingFields?: boolean;
  closedPeriods?: { from: string; through: string }[];
}) {
  const router = useRouter();
  const toast = useToast();
  const prefix = useId();
  const editor = useRef<HTMLFieldSetElement>(null);
  useSubmitErrors(editor, !sheet);
  const seq = useRef((report ?? copy)?.lines.length ?? 0);
  const [card, setCard] = useState(cardOnly);
  const other = useRef<{ line: EditorLine | null; lines: EditorLine[] } | null>(null);
  const [savedId, setSavedId] = useState(report?.id);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    ((report ?? copy)?.lines ?? []).map((saved, key) => {
      // A copy is another purchase: its rate follows the new date.
      const line: Omit<EditorLine, "key"> =
        report && saved.taxRateChosen ? { ...saved, touched: { taxRate: true } } : saved;
      const price = types.find((type) => type.id === line.itemId)?.unitPriceTenths;
      if (!allowSubmit || !line.distance || !price) return { ...line, key };
      // Saving a draft uses the current price, so show the amount it will become.
      const distance = { ...line.distance, unitPriceTenths: price };
      return { ...line, key, distance, amount: distanceAmount(distance).toString() };
    }),
  );
  const firstKind =
    types.find(
      (type) =>
        type.available &&
        type.id === preferredItemId &&
        !type.unitPriceTenths &&
        !type.transportDefault,
    ) ??
    types.find((type) => type.available && !type.transportDefault && !type.unitPriceTenths) ??
    types.find((type) => type.available);
  const [line, setLine] = useState<EditorLine | null>(() =>
    !report && !copy && firstKind ? newLine(seq.current, firstKind, source) : null,
  );
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmLineClose, setConfirmLineClose] = useState(false);
  const [lineChanged, setLineChanged] = useState(false);
  const [dealErrors, setDealErrors] = useState<Record<number, string>>({});
  const readingId =
    line?.uploaded?.ok && line.uploaded.data.reading
      ? line.uploaded.data.id
      : !line?.receipt && autoRead
        ? line?.documentId
        : null;
  const { summaries, timedOut } = useReadingStates(
    readingId ? [readingId] : [],
    "/me/expenses/readings",
    applyReading,
  );
  const reading = readingId ? summaries.get(readingId) : undefined;
  const values = useMemo(
    () => (reading?.state === "ready" ? receiptValues(reading) : null),
    [reading],
  );
  const lastKind = useRef(firstKind?.id);
  const [lineError, setLineError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();
  const kind = line ? types.find((type) => type.id === line.itemId) : undefined;
  const closedMonths = [
    ...new Set(
      lines
        .filter((row) =>
          closedPeriods.some(
            (period) => row.spentOn >= period.from && row.spentOn <= period.through,
          ),
        )
        .map((row) => row.spentOn.slice(0, 7)),
    ),
  ];
  const total = lines.reduce((sum, row) => sum + BigInt(row.amount), 0n);
  const closeGuard = useContext(ApplicationCloseGuard);
  const hasLineInput =
    line && (lineChanged || line.description || line.amount || line.receipt || line.documentId);
  const visibleLines = line && hasLineInput ? withLine(line) : lines;
  const visibleAmount = visibleLines.reduce(
    (sum, item) => sum + (/^\d+$/.test(item.amount) ? BigInt(item.amount) : 0n),
    0n,
  );
  const missingEvidence = missingExpenseEvidenceCount(visibleLines);
  const summary = `明細 ${visibleLines.length} 件 · ${yen(visibleAmount)} 円`;
  useEffect(() => {
    closeGuard?.({ summary: dirty ? summary : null, saving });
    return () => closeGuard?.({ summary: null, saving: false });
  }, [closeGuard, dirty, saving, summary]);

  function openLine(item: EditorLine) {
    const type = types.find((row) => row.id === item.itemId);
    if (!allowSubmit || !type || !!type.unitPriceTenths === !!item.distance) return item;
    // The company changed how this kind is calculated after the line was written.
    const { distance } = newLine(item.key, type, null);
    return { ...item, distance, amount: "" };
  }

  function newLine(key: number, type: Kind, suggested: PreapprovalReference | null): EditorLine {
    const transport = !card && type.transportDefault ? EMPTY_TRANSPORT : undefined;
    return {
      key,
      taxRate: expenseTaxRateOn(type, today),
      ...(needsRegistration(type, { transport, amount: "" })
        ? { registration: "unknown" as const }
        : {}),
      ...(!card && type.unitPriceTenths
        ? {
            distance: {
              departure: "",
              arrival: "",
              direction: "one_way",
              distanceTenths: "",
              unitPriceTenths: type.unitPriceTenths,
            },
          }
        : {}),
      itemId:
        card || (!type.transportDefault && !type.unitPriceTenths && !suggested) ? "" : type.id,
      spentOn: today,
      description: suggested?.title ?? "",
      amount:
        suggested && !type.transportDefault && !type.unitPriceTenths
          ? String(suggested.estimatedAmount)
          : "",
      ...(transport ? { transport } : {}),
    };
  }

  function startLine() {
    const type = types.find((item) => item.id === lastKind.current && item.available) ?? firstKind;
    if (!type) return;
    seq.current += 1;
    setLineError(null);
    setLineChanged(false);
    setLine(newLine(seq.current, type, null));
  }

  function lineErrorFor(item: EditorLine) {
    if (card && !item.receipt) return "領収書を選んでください";
    if (!item.itemId) return "経費の種類を選んでください";
    const available = types.some((type) => type.available && type.id === item.itemId);
    if (
      !available ||
      !item.spentOn ||
      !/^[1-9][0-9]{0,8}$/.test(item.amount) ||
      !item.description.trim()
    ) {
      return item.transport
        ? "利用区間、目的、運賃を確認してください"
        : "利用日、内容、金額を確認してください";
    }
    if (item.registrationNumber?.trim()) {
      const number = normalizeInvoiceRegistrationNumber(item.registrationNumber);
      const problem = number && invoiceRegistrationNumberProblem(number);
      if (problem) return problem;
    }
    const rateProblem = expenseTaxRateProblem(item.taxRate, item.spentOn);
    if (rateProblem) return rateProblem;
    const route = item.transport ?? item.distance;
    if (route && (!route.departure.trim() || !route.arrival.trim())) {
      return "利用区間を確認してください";
    }
    return null;
  }

  function withLine(current: EditorLine) {
    // One receipt has one 登録番号: what is entered for a part answers the other parts too.
    const rows = lines.map((row) => {
      if (row.key === current.key) return current;
      const { registration, registrationNumber } = current;
      return row.registration === "unknown" && registration && samePurchase(row, current)
        ? { ...row, registration, registrationNumber }
        : row;
    });
    return rows.includes(current) ? rows : [...rows, current];
  }

  function update(patch: Partial<EditorLine>) {
    setDirty(true);
    setLineChanged(true);
    setLine((current) => current && { ...current, ...patch });
  }

  function chooseReceipt(receipt: File) {
    const upload = uploadReceipt(receipt);
    const reset: Partial<EditorLine> = {};
    if (line?.applied && !line.transport && !line.distance) {
      if (!line.touched?.spentOn && line.spentOn === values?.spentOn) reset.spentOn = today;
      if (!line.touched?.amount && line.amount === values?.amount) reset.amount = "";
      if (!line.touched?.description && line.description === values?.description)
        reset.description = "";
      if (!line.touched?.taxRate && line.taxRate === values?.taxRate)
        reset.taxRate = kind ? expenseTaxRateOn(kind, reset.spentOn ?? line.spentOn) : "10";
      if (
        !line.touched?.registrationNumber &&
        values?.registrationNumber &&
        line.registrationNumber === values.registrationNumber
      ) {
        reset.registration = "unknown";
        reset.registrationNumber = null;
      }
    }
    update({
      ...reset,
      receipt,
      upload,
      uploaded: undefined,
      documentId: null,
      applied: undefined,
    });
    setError(null);
  }

  useEffect(() => {
    const upload = line?.upload;
    if (!upload || line?.uploaded) return;
    void upload.then((result) =>
      setLine((current) =>
        current?.upload === upload ? { ...current, uploaded: result } : current,
      ),
    );
  }, [line?.upload, line?.uploaded]);

  function touch(field: ReceiptField, patch: Partial<EditorLine>) {
    update({ ...patch, touched: { ...line?.touched, [field]: true } });
  }

  function applyReading(summary: ReadingSummary) {
    if (summary.state !== "ready") return;
    const values = receiptValues(summary);
    const readingId = summary.id;
    setLine((current) => {
      if (
        !current ||
        current.applied === readingId ||
        (current.uploaded?.ok ? current.uploaded.data.id : current.documentId) !== readingId
      )
        return current;
      const next = { ...current, applied: readingId };
      if (
        !current.touched?.spentOn &&
        !current.documentId &&
        current.spentOn === today &&
        values.spentOn
      ) {
        next.spentOn = values.spentOn;
        next.taxRate = rateOnDate(
          current,
          types.find((type) => type.id === current.itemId),
          values.spentOn,
          values.taxRate,
        );
      }
      if (!current.transport && !current.distance) {
        if (!current.touched?.amount && !current.amount && /^[1-9][0-9]{0,8}$/.test(values.amount))
          next.amount = values.amount;
        if (!current.touched?.description && !current.description)
          next.description = values.description;
        if (
          !current.touched?.taxRate &&
          !current.documentId &&
          values.taxRate &&
          current.taxRate !== "none"
        )
          next.taxRate = values.taxRate;
        if (
          !current.touched?.registrationNumber &&
          !current.registrationNumber &&
          (!current.registration || current.registration === "unknown") &&
          values.registrationNumber
        ) {
          next.registration = "registered";
          next.registrationNumber = values.registrationNumber;
        }
      }
      return next;
    });
  }

  /** Other lines of this report on the same receipt. */
  const sharing = line ? lines.filter((row) => row.key !== line.key && sameReceipt(row, line)) : [];
  const asksRegistration =
    line &&
    kind &&
    needsRegistration(
      kind,
      line,
      sharing.filter((row) => samePurchase(row, line)),
    );

  function suggestion(field: ReceiptField) {
    const value = values?.[field];
    if (!line || !value || value === line[field]) return null;
    // One receipt split into several lines: its total is not the amount of any of them.
    if (field === "amount" && sharing.length) return null;
    const label =
      field === "amount"
        ? yen(BigInt(value)) + " 円"
        : field === "taxRate"
          ? value + "%"
          : field === "spentOn"
            ? formatDate(value)
            : value;
    return (
      <Button
        variant="ghost"
        className="h-11 max-w-full justify-start px-1 text-sm"
        onClick={() =>
          touch(
            field,
            field === "registrationNumber"
              ? {
                  registration: "registered",
                  registrationNumber: value,
                  taxOverride: undefined,
                }
              : { [field]: value, taxOverride: undefined },
          )
        }
      >
        <span className="truncate">読み取り {label}</span>
      </Button>
    );
  }

  function updateTransport(transport: ExpenseTransport) {
    update({ transport, amount: fareText(transport), description: transport.purpose });
  }

  function updateDistance(distance: ExpenseDistance) {
    update({ distance, amount: distanceText(distance) });
  }

  // A receipt read with several rates becomes a line of each at once: its total stays as it is.
  const readRates = EXPENSE_TAX_RATES.flatMap((taxRate) => {
    const rows = reading?.rates?.filter((row) => String(row.rate) === taxRate) ?? [];
    return rows.length
      ? [{ taxRate, amount: String(rows.reduce((sum, row) => sum + BigInt(row.amount), 0n)) }]
      : [];
  });
  const hasRate = !!kind && expenseTaxRate(kind.taxCategoryCode) !== "none";
  const split =
    hasRate && readRates.length > 1 && !sharing.length && line?.amount === reading?.amount
      ? readRates
      : null;
  // Otherwise the amount of one rate of food is written by hand beside the 10% line.
  const readFood = readRates.filter((row) => FOOD_RATES.some((rate) => rate === row.taxRate));
  const onReceipt = [line, ...sharing].map((row) => row?.taxRate);
  const foodRate =
    line?.taxRate !== "10" ||
    (readRates.length > 0 && (!readFood.length || readRates.length === readFood.length))
      ? undefined
      : readFood.length
        ? readFood.find((row) => !onReceipt.includes(row.taxRate))?.taxRate
        : FOOD_RATES.some((rate) => onReceipt.includes(rate))
          ? undefined
          : foodRateOn(line.spentOn);
  const splitCount = split ? split.length : foodRate ? 2 : 0;

  function splitRate() {
    if (!line || !splitCount || withLine(line).length + splitCount > 31) return;
    const part = (row: Pick<EditorLine, "taxRate" | "amount">): EditorLine => ({
      ...line,
      ...row,
      taxOverride: undefined,
      touched: { ...line.touched, amount: true, taxRate: true },
    });
    const rows = split ? split.map(part) : [line, part({ taxRate: foodRate!, amount: "" })];
    const numbered = rows.map((row, index) => (index ? { ...row, key: (seq.current += 1) } : row));
    setLines([...withLine(numbered[0]!), ...numbered.slice(1, -1)]);
    setLine(numbered.at(-1)!);
    setLineChanged(true);
    setDirty(true);
    setLineError(null);
  }

  function addLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!line) return;
    const problem = lineErrorFor(line);
    if (problem) {
      setLineError(problem);
      return;
    }
    lastKind.current = line.itemId;
    setDirty(true);
    setLines(withLine(line));
    setLine(null);
    setLineChanged(false);
    setLineError(null);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const submitting = card || (allowSubmit && submitter?.getAttribute("value") === "submit");
    const inProgress = hasLineInput;
    let nextLines = lines;
    if (line && (inProgress || card)) {
      const problem = lineErrorFor(line);
      if (problem) {
        setLineError(problem);
        return;
      }
      nextLines = withLine(line);
    }
    if (submitting && nextLines.length === 0) {
      setError("明細を入れてください");
      return;
    }
    if (savedId) form.set("id", savedId);
    const enteredTitle = form.get("title");
    if (typeof enteredTitle !== "string" || !enteredTitle.trim()) {
      const first = nextLines[0];
      const title =
        nextLines.length > 1
          ? `立替精算 ${nextLines.length} 件`
          : first?.description || "立替精算の下書き";
      form.set("title", title);
    }
    if (source && !report && !savedId) form.set("preapprovalId", source.id);
    setError(null);
    setDealErrors({});
    startTransition(async () => {
      const payload: ExpenseReportLine[] = [];
      for (const { receipt, upload, uploaded, touched, applied, key: _key, ...item } of nextLines) {
        if (receipt && upload) {
          const saved = await upload;
          if (!saved.ok) {
            setError(saved.error);
            return;
          }
          item.documentId = saved.data.id;
        }
        item.taxRateChosen = touched?.taxRate || undefined;
        payload.push(item as ExpenseReportLine);
      }
      if (card) {
        const result = await submitCardReceiptAction(payload[0]);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        toast("領収書を提出しました");
        router.replace("/me/expenses");
        router.refresh();
        return;
      }
      form.set("lines", JSON.stringify(payload));
      const result = await saveExpenseReportAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const id = result.data;
      setSavedId(id);
      setDirty(false);
      if (submitting) {
        const approval = await expenseReportAction(id, "submit", "");
        if (!approval.ok) {
          const errors: Record<number, string> = {};
          nextLines.forEach((row, index) => {
            const problem = approval.fieldErrors["lines." + index + ".dealId"];
            if (problem) errors[row.key] = problem;
          });
          setDealErrors(errors);
          setError(`${approval.error}。下書きに保存しました。`);
          return;
        }
        if (approval.data.status === "pending")
          toast("申請しました", {
            action: {
              label: "取り消す",
              run: () => {
                void expenseReportAction(id, "withdraw", "", approval.data.revision).then(
                  (undone) => {
                    toast(
                      undone.ok ? "申請を取り消しました。下書きに戻しました" : undone.error,
                      undone.ok ? undefined : { tone: "error" },
                    );
                    router.refresh();
                  },
                );
              },
            },
          });
        else toast("承認を省略して支払待ちにしました");
      } else {
        toast(report ? "立替精算を保存しました" : "下書きに保存しました");
      }
      if (sheet) router.replace("/me/expenses");
      else if (!report) router.push(`/me/expenses/${id}`);
      router.refresh();
    });
  }

  const actions = (
    <>
      {allowSubmit && !card ? (
        <Button
          type="submit"
          form={prefix}
          value="draft"
          className={sheet ? "mr-auto min-h-11" : "min-h-11"}
          disabled={saving}
        >
          下書きに保存
        </Button>
      ) : null}
      <Button
        type="submit"
        form={prefix}
        value={allowSubmit ? "submit" : "draft"}
        variant="primary"
        className="min-h-11"
        disabled={saving}
      >
        {card ? "領収書を提出する" : allowSubmit ? "申請する" : "保存"}
      </Button>
    </>
  );

  const picker = line ? (
    <ReceiptPicker
      id={prefix + "-receipt"}
      file={line.receipt}
      savedUrl={line.documentId ? savedPhotos[line.documentId] : undefined}
      savedName={line.documentId ? savedNames[line.documentId] : undefined}
      required={card}
      error={line.uploaded && !line.uploaded.ok ? line.uploaded.error : undefined}
      status={
        readingId
          ? timedOut || reading?.state === "manual"
            ? "手で入力"
            : reading?.state === "ready"
              ? "読み取り済み"
              : "読み取り中"
          : undefined
      }
      choose={chooseReceipt}
      clear={() =>
        update({
          receipt: undefined,
          upload: undefined,
          uploaded: undefined,
          documentId: null,
          applied: undefined,
        })
      }
    />
  ) : null;
  const body = (
    <fieldset
      ref={editor}
      disabled={saving}
      className="min-w-0 space-y-4 [&_button]:min-h-11 [&_input]:min-h-11 [&_select]:min-h-11 [&_input]:min-w-0 [&_summary]:min-h-11"
      onChange={() => setDirty(true)}
    >
      {cardAvailable ? (
        <FormField label="支払方法" htmlFor={prefix + "-payment"}>
          <Select
            id={prefix + "-payment"}
            value={card ? "card" : "claim"}
            disabled={saving || cardOnly}
            onChange={(event) => {
              const selected = event.target.value === "card";
              setCard(selected);
              setError(null);
              setLineError(null);
              const previous = other.current;
              other.current = { line, lines };
              setLines(previous?.lines ?? []);
              setLine(
                previous
                  ? previous.line
                  : firstKind
                    ? {
                        ...newLine(++seq.current, firstKind, null),
                        itemId: "",
                        transport: undefined,
                        distance: undefined,
                        amount: "",
                      }
                    : null,
              );
            }}
          >
            {!cardOnly ? <option value="claim">立替</option> : null}
            <option value="card">会社のカード</option>
          </Select>
        </FormField>
      ) : null}
      {!card && closedMonths.length ? (
        <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
          {closedMonths.join("、")} は締めています。経理に締めを戻すか、別の扱いを相談してください。
        </p>
      ) : null}
      <form id={prefix} onSubmit={save} className="space-y-3">
        {!card && claimants?.length ? (
          <FormField label="立替えた人" htmlFor={`${prefix}-claimant`}>
            <Select id={`${prefix}-claimant`} name="claimantId" defaultValue={claimantId}>
              {claimants.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
      </form>
      {!card && (lines.length || !line) ? (
        <>
          <div className="divide-y divide-border border-y border-border">
            {lines.length ? (
              lines.map((item) => (
                <div
                  key={item.key}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-0.5 py-2.5 text-sm min-[460px]:grid-cols-[5.5rem_minmax(0,1fr)_auto]"
                >
                  <p className="col-span-2 self-center text-xs text-muted min-[460px]:col-span-1">
                    {formatDate(item.spentOn)}
                  </p>
                  <div className="min-w-0 break-words">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-auto min-h-11 max-w-full justify-start whitespace-normal px-0 text-left"
                      onClick={() => {
                        setLine(openLine(item));
                        setLineError(null);
                      }}
                      disabled={line !== null || saving}
                    >
                      {types.find((type) => type.id === item.itemId)?.name ??
                        item.itemName ??
                        item.description}
                    </Button>
                    <p className="text-xs text-muted">
                      {item.transport
                        ? `${item.transport.departure} → ${item.transport.arrival} · ${item.transport.purpose}`
                        : item.description}
                    </p>
                    <p className="break-words text-xs text-muted">{expenseLineDetails(item)}</p>
                    {dealErrors[item.key] && (
                      <p className="text-sm text-danger">{dealErrors[item.key]}</p>
                    )}
                    {item.receipt || item.documentId ? (
                      <p className="text-xs text-muted">証憑あり</p>
                    ) : null}
                  </div>
                  <div className="text-right">
                    <span className="num">{yen(BigInt(item.amount))} 円</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ml-1 min-h-11"
                      aria-label={`${types.find((type) => type.id === item.itemId)?.name ?? item.itemName ?? item.description} ${yen(BigInt(item.amount))} 円を外す`}
                      disabled={line !== null || saving}
                      onClick={() => {
                        setDirty(true);
                        setLines((rows) => rows.filter((row) => row.key !== item.key));
                      }}
                    >
                      外す
                    </Button>
                  </div>
                </div>
              ))
            ) : (
              <p className="py-3 text-sm text-muted">明細がありません</p>
            )}
          </div>
          <p className="text-sm font-semibold" aria-live="polite">
            {lines.length} 件 · 合計 {yen(total)} 円
          </p>
          {allowSubmit && missingEvidence > 0 ? (
            <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
              証憑がない明細 {missingEvidence} 件を含みます
            </p>
          ) : null}
        </>
      ) : null}
      {line ? (
        <form onSubmit={card ? save : addLine} className="space-y-3 border-t border-border pt-4">
          <div className="grid min-w-0 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            {picker}
            <div className="min-w-0 space-y-3">
              <FormField
                label="経費の種類"
                info={
                  card ? undefined : (
                    <InfoButton label="経費の種類">
                      3 万円未満の電車・バスは、区間と目的を入力すると領収書なしで申請できます。
                    </InfoButton>
                  )
                }
                htmlFor={`${prefix}-kind`}
                required
                help={kind?.description ?? undefined}
              >
                <Select
                  id={`${prefix}-kind`}
                  required
                  value={line.itemId}
                  onChange={(e) => {
                    const next = types.find((type) => type.id === e.target.value);
                    if (!next) return;
                    const initial = newLine(line.key, next, null);
                    const transport =
                      !card && next.transportDefault
                        ? (line.transport ?? EMPTY_TRANSPORT)
                        : undefined;
                    // Between kinds paid by distance, the route stays and the price changes.
                    const distance = initial.distance && {
                      ...(line.distance ?? initial.distance),
                      unitPriceTenths: initial.distance.unitPriceTenths,
                    };
                    // The rate has a field only for an entered amount: elsewhere it is the kind's,
                    // and it starts over on the way back.
                    const nextRate = expenseTaxRateOn(next, line.spentOn);
                    const fixedRate = nextRate === "none" || !!transport || !!distance;
                    const wasFixed = line.taxRate === "none" || !!line.transport || !!line.distance;
                    update({
                      itemId: e.target.value,
                      distance,
                      taxRate: fixedRate
                        ? nextRate
                        : wasFixed
                          ? values?.taxRate || nextRate
                          : line.touched?.taxRate || values?.taxRate
                            ? line.taxRate
                            : nextRate,
                      ...(fixedRate ? { touched: { ...line.touched, taxRate: false } } : {}),
                      registration:
                        nextRate !== "none" ? (line.registration ?? "unknown") : undefined,
                      registrationNumber: nextRate !== "none" ? line.registrationNumber : undefined,
                      taxOverride: undefined,
                      transport,
                      amount: transport
                        ? fareText(transport)
                        : distance
                          ? distanceText(distance)
                          : line.distance
                            ? ""
                            : line.amount,
                      ...(transport ? { description: transport.purpose } : {}),
                    });
                  }}
                >
                  <option value="">選ぶ</option>
                  {types
                    .filter(
                      (type) =>
                        (!card || !type.unitPriceTenths) &&
                        (type.available || type.id === line.itemId),
                    )
                    .map((type) => (
                      <option key={type.id} value={type.id} disabled={!type.available}>
                        {type.name}
                      </option>
                    ))}
                </Select>
              </FormField>
              {line.transport ? (
                <TransportFields
                  field={prefix}
                  line={line.transport}
                  recent={recent}
                  amount={line.amount}
                  change={updateTransport}
                />
              ) : line.distance ? (
                <TransportFields
                  field={prefix}
                  line={line.distance}
                  amount={line.amount}
                  recent={[]}
                  change={updateDistance}
                />
              ) : null}
              <FormField label="利用日" htmlFor={`${prefix}-date`} required>
                <Input
                  id={`${prefix}-date`}
                  type="date"
                  value={line.spentOn}
                  onChange={(e) =>
                    touch("spentOn", {
                      spentOn: e.target.value,
                      taxRate: rateOnDate(line, kind, e.target.value, values?.taxRate),
                      taxOverride: undefined,
                    })
                  }
                  required
                />
                {suggestion("spentOn")}
              </FormField>

              {!line.transport && !line.distance ? (
                <FormField label="金額（円）" htmlFor={`${prefix}-amount`} required>
                  <Input
                    id={`${prefix}-amount`}
                    inputMode="numeric"
                    pattern="[1-9][0-9]*"
                    maxLength={9}
                    value={line.amount}
                    onChange={(e) => touch("amount", { amount: e.target.value })}
                    required
                  />
                  {suggestion("amount")}
                </FormField>
              ) : null}
              {!line.transport ? (
                <FormField label="内容" htmlFor={`${prefix}-detail`} required>
                  <Input
                    id={`${prefix}-detail`}
                    maxLength={60}
                    value={line.description}
                    onChange={(e) => touch("description", { description: e.target.value })}
                    required
                  />
                  {suggestion("description")}
                </FormField>
              ) : null}
              {!card && deals && (deals.length > 0 || line.dealId) ? (
                <FormField label="案件" htmlFor={prefix + "-deal"} error={dealErrors[line.key]}>
                  <Select
                    id={prefix + "-deal"}
                    value={line.dealId ?? ""}
                    onChange={(e) => {
                      setDealErrors({ ...dealErrors, [line.key]: "" });
                      update({ dealId: e.currentTarget.value || undefined });
                    }}
                  >
                    <option value="">なし</option>
                    {line.dealId && !deals.some((d) => d.id === line.dealId) && (
                      <option value={line.dealId}>案件を選び直してください</option>
                    )}
                    {deals.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.customer} {d.title}
                      </option>
                    ))}
                  </Select>
                </FormField>
              ) : null}
            </div>
          </div>
          {kind && hasRate && !line.transport && !line.distance ? (
            <FormField label="税率" htmlFor={prefix + "-rate"}>
              <Select
                id={prefix + "-rate"}
                value={line.taxRate ?? expenseTaxRateOn(kind, line.spentOn)}
                onChange={(event) =>
                  touch("taxRate", {
                    taxRate: EXPENSE_TAX_RATES.find((rate) => rate === event.target.value) ?? "10",
                    taxOverride: undefined,
                  })
                }
              >
                {EXPENSE_TAX_RATES.filter(
                  (rate) =>
                    rate === line.taxRate ||
                    rate !== "1" ||
                    offersTaxCategory("purchase_1r", line.spentOn),
                ).map((rate) => (
                  <option key={rate} value={rate}>
                    {RATE_LABELS[rate]}
                  </option>
                ))}
              </Select>
              {suggestion("taxRate")}
            </FormField>
          ) : null}
          {!card &&
          kind &&
          splitCount > 0 &&
          !line.transport &&
          !line.distance &&
          (line.receipt || line.documentId) ? (
            <Button
              type="button"
              disabled={!!lineErrorFor(line) || withLine(line).length + splitCount > 31}
              onClick={splitRate}
            >
              {split?.length === 2
                ? `${split[1]!.taxRate}% の ${yen(BigInt(split[1]!.amount))} 円を分ける`
                : split
                  ? "税率ごとに分ける"
                  : `${foodRate}% の金額を分ける`}
            </Button>
          ) : null}
          {asksRegistration ? (
            <FormField label="登録番号の有無" htmlFor={prefix + "-registration"}>
              <Select
                id={prefix + "-registration"}
                value={line.registration ?? "unknown"}
                onChange={(event) => {
                  const value = event.target.value;
                  touch("registrationNumber", {
                    registration:
                      value === "registered" ? "registered" : value === "none" ? "none" : "unknown",
                    registrationNumber: null,
                    taxOverride: undefined,
                  });
                }}
              >
                <option value="unknown">不明</option>
                <option value="registered">あり</option>
                <option value="none">なし</option>
              </Select>
            </FormField>
          ) : null}
          {asksRegistration && line.registration === "registered" ? (
            <FormField label="登録番号（任意）" htmlFor={prefix + "-number"}>
              <Input
                id={prefix + "-number"}
                value={line.registrationNumber ?? ""}
                maxLength={24}
                onChange={(event) =>
                  touch("registrationNumber", { registrationNumber: event.target.value })
                }
              />
            </FormField>
          ) : null}
          {asksRegistration ? suggestion("registrationNumber") : null}
          {postingTaxes[line.key] ? (
            <FormField label="税区分" htmlFor={prefix + "-tax"}>
              <Select
                id={prefix + "-tax"}
                value={line.taxOverride ?? ""}
                onChange={(event) => update({ taxOverride: event.target.value || undefined })}
              >
                <option value="">{postingTaxes[line.key]?.selected ? "自動" : "選択"}</option>
                {postingTaxes[line.key]?.options.map((option) => (
                  <option value={option.code} key={option.code}>
                    {option.name}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          {!card && !line.transport && showAccountingFields ? (
            <details>
              <summary className="cursor-pointer text-sm font-medium">先方番号</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <FormField label="先方番号" htmlFor={`${prefix}-external-number`}>
                  <Input
                    id={`${prefix}-external-number`}
                    value={line.externalNumber ?? ""}
                    maxLength={100}
                    onChange={(event) => update({ externalNumber: event.currentTarget.value })}
                  />
                </FormField>
                <FormField label="採番者" htmlFor={`${prefix}-external-issuer`}>
                  <Input
                    id={`${prefix}-external-issuer`}
                    value={line.externalIssuer ?? ""}
                    maxLength={200}
                    onChange={(event) => update({ externalIssuer: event.currentTarget.value })}
                  />
                </FormField>
                <FormField label="別取引として記録する理由" htmlFor={`${prefix}-duplicate-reason`}>
                  <Input
                    id={`${prefix}-duplicate-reason`}
                    value={line.duplicateReason ?? ""}
                    maxLength={300}
                    onChange={(event) => update({ duplicateReason: event.currentTarget.value })}
                  />
                </FormField>
              </div>
            </details>
          ) : null}
          {lineError ? (
            <p role="alert" className="text-sm text-danger">
              {lineError}
            </p>
          ) : null}
          {!card ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => (lineChanged ? setConfirmLineClose(true) : setLine(null))}
              >
                入力を閉じる
              </Button>
              <ConfirmDialog
                open={confirmLineClose}
                title="明細の入力を破棄しますか"
                confirmLabel="入力を破棄する"
                variant="danger"
                onCancel={() => setConfirmLineClose(false)}
                onConfirm={() => {
                  setConfirmLineClose(false);
                  setLineChanged(false);
                  setLine(null);
                }}
              />
              <Button size="sm" type="submit" disabled={!kind?.available}>
                明細に入れる
              </Button>
            </div>
          ) : null}
        </form>
      ) : (
        <Button
          size="sm"
          onClick={startLine}
          disabled={saving || lines.length >= 30 || !types.some((type) => type.available)}
        >
          明細を足す
        </Button>
      )}
      {!card && source && !report ? <PreapprovalSummary source={source} /> : null}
      {!card && !source ? <PreapprovalReminder amount={total} threshold={threshold} /> : null}
      {!cardOnly ? (
        <details hidden={card} open={report || source ? true : undefined}>
          <summary className="mb-2 cursor-pointer text-sm">題とコメント</summary>
          <div className="space-y-3">
            <FormField label="題" htmlFor={`${prefix}-title`}>
              <Input
                id={`${prefix}-title`}
                name="title"
                form={prefix}
                defaultValue={report?.title ?? copy?.title ?? source?.title}
                maxLength={80}
              />
            </FormField>
            <FormField label="申請者のコメント" htmlFor={`${prefix}-comment`}>
              <Input
                id={`${prefix}-comment`}
                name="comment"
                form={prefix}
                defaultValue={report?.comment ?? ""}
                maxLength={500}
              />
            </FormField>
          </div>
        </details>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {!sheet ? <div className="flex flex-wrap justify-end gap-2">{actions}</div> : null}
    </fieldset>
  );

  return sheet ? (
    <Sheet
      open
      wide
      title="経費を申請"
      {...(!card && approvalContext ? { description: approvalContext } : {})}
      onClose={() => {
        if (saving) return;
        if (dirty) setConfirmClose(true);
        else router.replace("/me/expenses");
      }}
      footer={actions}
    >
      {body}
      <ConfirmDialog
        open={confirmClose}
        title="入力を破棄しますか"
        confirmLabel="入力を破棄する"
        variant="danger"
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => router.replace("/me/expenses", { scroll: false })}
      >
        {summary}
      </ConfirmDialog>
    </Sheet>
  ) : (
    body
  );
}

function TransportFields<T extends ExpenseTransport | ExpenseDistance>({
  line,
  field,
  amount,
  recent,
  change,
}: {
  line: T;
  field: string;
  amount: string;
  recent: ExpenseTransport[];
  change: (transport: T) => void;
}) {
  const patch = (data: Partial<ExpenseTransport & ExpenseDistance>) => change({ ...line, ...data });
  return (
    <>
      {recent.length ? (
        <div className="space-y-1">
          <p className="text-xs font-bold text-muted">最近使った区間</p>
          <div className="flex flex-wrap gap-1">
            {recent.map((route) => (
              <Button
                size="sm"
                key={JSON.stringify([route.departure, route.arrival])}
                className="max-w-full whitespace-normal break-words"
                onClick={() => patch(route)}
              >
                {route.departure} → {route.arrival}（
                {route.direction === "round_trip" ? "往復" : "片道"}）
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="grid gap-3 min-[480px]:grid-cols-2">
        <FormField label="出発" htmlFor={`${field}-from`} required>
          <Input
            id={`${field}-from`}
            value={line.departure}
            maxLength={40}
            required
            onChange={(e) => patch({ departure: e.target.value })}
          />
        </FormField>
        <FormField label="到着" htmlFor={`${field}-to`} required>
          <Input
            id={`${field}-to`}
            value={line.arrival}
            maxLength={40}
            required
            onChange={(e) => patch({ arrival: e.target.value })}
          />
        </FormField>
      </div>
      <Checkbox
        label="往復"
        checked={line.direction === "round_trip"}
        onChange={(e) => patch({ direction: e.target.checked ? "round_trip" : "one_way" })}
      />
      {"distanceTenths" in line ? (
        <FormField label="片道の距離（km）" htmlFor={field + "-km"} required>
          <Input
            id={field + "-km"}
            inputMode="decimal"
            pattern="[0-9]+([.][0-9])?"
            required
            defaultValue={line.distanceTenths ? tenthsText(line.distanceTenths) : ""}
            onChange={(event) => patch({ distanceTenths: parseTenths(event.target.value) })}
          />
          <span className="text-sm">単価 {tenthsText(line.unitPriceTenths)} 円/km</span>
        </FormField>
      ) : (
        <>
          <FormField label="目的" htmlFor={`${field}-purpose`} required>
            <Input
              id={`${field}-purpose`}
              value={line.purpose}
              maxLength={60}
              required
              onChange={(e) => patch({ purpose: e.target.value })}
            />
          </FormField>
          <FormField label="片道の運賃（円）" htmlFor={`${field}-fare`} required>
            <Input
              id={`${field}-fare`}
              inputMode="numeric"
              pattern="[1-9][0-9]*"
              maxLength={9}
              value={line.oneWayFare}
              required
              onChange={(e) => patch({ oneWayFare: e.target.value })}
            />
          </FormField>
        </>
      )}
      <p className="text-sm font-semibold" aria-live="polite">
        金額 {amount ? `${yen(BigInt(amount))} 円` : "—"}
      </p>
      {"oneWayFare" in line ? (
        <p className="text-xs text-muted">
          {amount && BigInt(amount) >= 30_000n
            ? "証憑必須 · 3 万円以上"
            : "証憑任意 · 3 万円未満の電車・バス"}
        </p>
      ) : null}
    </>
  );
}
