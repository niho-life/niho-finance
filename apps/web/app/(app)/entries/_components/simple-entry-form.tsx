"use client";

import { DealField } from "@/components/entry-deal";
import type { DocumentDeal } from "@niho-finance/db";
import { NumberedEvidenceFields } from "@/components/ui/numbered-evidence-fields";

import type {
  EntryCandidates,
  EntryFormOptions,
  ExpenseFormOptions,
  ExpenseWaitDraft,
  ExpenseWaitListRow,
  ExpenseAssetDecision,
  loadExpenseAssetLimits,
} from "@niho-finance/db";
import {
  buildDetailedSimpleEntry,
  CORPORATE_SEGMENT_CODE,
  EQUIPMENT_ACCOUNT_CODE,
  isDepreciableAccount,
  suggestsFixedAsset,
  usefulLifeHint,
  specialSmallAssetLimit,
  SEGMENT_REQUIRED_KINDS,
  SMALL_ASSET_LIMIT,
  LUMP_SUM_LIMIT,
  formatYenInput,
  bookOnlyPurchase,
  getTaxCategory,
  isCalendarDate,
  isReservedAccount,
  LedgerValidationError,
  parseYenInput,
  SIMPLE_DETAIL_LIMIT,
  splitTaxInclusive,
  taxCategoryCodeOn,
  prepaidPaymentDetail,
  walletAccountIdsOf,
  type CalendarDate,
  type EntryCounterpart,
  type TaxDirection,
} from "@niho-finance/ledger";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { DefaultWalletsButton } from "@/components/wallets/default-wallets-button";
import { Uploader } from "../../documents/_components/uploader";
import { formLevelErrors, withoutFieldErrors, type ActionError } from "@/lib/action-types";
import {
  bookedTaxCategory,
  expenseTaxCategory,
  selectedEvidenceTax,
  type TaxSource,
} from "@/lib/evidence-tax";
import { entryNo, formatYenDisplay, walletLabel } from "@/lib/format";
import { actionHref } from "@/lib/action-center-view";
import { defaultExpenseDescription } from "@/lib/expense-account-choices";
import { accountFromReading, lateReadingPatch, type ReadingField } from "@/lib/late-reading";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import { postSimpleEntryAction } from "../actions";
import { loadExpenseEvidenceAction, type ExpenseEvidenceSelection } from "../../expenses/actions";
import {
  loadExpenseWaitCandidatesAction,
  registerExpenseWaitFromStatementAction,
  recordExpenseWaitAction,
  saveExpenseWaitAction,
  undoExpenseWaitMatchAction,
} from "../../expenses/waiting/actions";
import { ExpenseScheduleFields } from "./expense-schedule-fields";
import type { ExpenseScheduleInput } from "@niho-finance/db";
import { defaultSimpleEntryCounterpart } from "./default-counterpart";
import {
  ExpenseAssetFields,
  type AssetDraft,
  type AssetDecisionKind,
} from "./expense-asset-fields";
import { defaultEntryDateWithReason, entryDateHelp } from "./entry-date";
import { entryFormKeyDown } from "./entry-keys";
import {
  accountLabel,
  AccountAutocomplete,
  ChoiceOptions,
  DateField,
  EntryFormActions,
  fiscalYearOn,
  FormAlerts,
  partnerLabel,
  TagsField,
  TaxCategoryOptions,
} from "./form-kit";

type FlowType = "income" | "expense";

interface Draft {
  externalNumber: string;
  duplicateReason: string;
  entryDate: string;
  description: string;
  /** `wallet:<id>` or `account:<id>` (11 §4.1). */
  counterpart: string;
  accountId: string;
  amount: string;
  taxCategoryCode: string;
  segmentId: string;
  partnerId: string;
  memoTagIds: string[];
}

type Detail = Pick<
  Draft,
  "accountId" | "amount" | "taxCategoryCode" | "segmentId" | "memoTagIds"
> & {
  key: number;
  deduction: boolean;
  /** 税区分 is the account's default: the date decides between its 8% and 1% (02 §3). */
  taxByDefault?: boolean;
  schedule?: ExpenseScheduleInput | undefined;
};

function detailValues(row: Detail) {
  const { key: _key, deduction, taxByDefault: _taxByDefault, ...fields } = row;
  const amount = parseYenInput(fields.amount);
  return {
    ...fields,
    amount: amount !== null && deduction ? (-amount).toString() : fields.amount,
  };
}

/** The fields the owner chose by hand: defaults no longer overwrite them (11 §4). */
interface Edited {
  accountId: boolean;
  segmentId: boolean;
}

const FIELDS = new Set([
  "externalNumber",
  "duplicateReason",
  "entryDate",
  "description",
  "counterpart",
  "accountId",
  "amount",
  "taxCategoryCode",
  "segmentId",
  "partnerId",
  "memoTagIds",
  "dueDate",
]);

const TEXT = {
  income: {
    counterpart: "入金先",
    account: "科目",
    direction: "sales",
    defaultTax: "sales_10",
    taxLine: "仮受消費税",
  },
  expense: {
    counterpart: "支払元",
    account: "科目",
    direction: "purchase",
    defaultTax: "purchase_10",
    taxLine: "仮払消費税",
  },
} as const satisfies Record<
  FlowType,
  {
    counterpart: string;
    account: string;
    direction: TaxDirection;
    defaultTax: string;
    taxLine: string;
  }
>;

const REVENUE_GROUP_ORDER = ["sales", "non_operating_income", "extraordinary_income"];

type Account = EntryFormOptions["accounts"][number];

/**
 * 収入: revenue (売上高・営業外収益 の順). 支出: expenses, then non-cash assets, then liabilities.
 * The accounts the ledger refuses here are left out (`isReservedAccount`: wallets' accounts, cash,
 * 仮払・仮受消費税): money in a wallet is chosen as the wallet.
 */
function accountChoices(
  type: FlowType,
  accounts: readonly Account[],
  walletAccountIds: ReadonlySet<string>,
): Account[] {
  const usable = accounts.filter((account) => !isReservedAccount(account, walletAccountIds));
  if (type === "income") {
    return usable
      .filter((account) => account.kind === "revenue")
      .sort(
        (a, b) =>
          REVENUE_GROUP_ORDER.indexOf(a.group) - REVENUE_GROUP_ORDER.indexOf(b.group) ||
          a.code.localeCompare(b.code),
      );
  }
  return [
    ...usable.filter((account) => account.kind === "expense"),
    ...usable.filter((account) => account.kind === "asset"),
    ...usable.filter((account) => account.kind === "liability"),
  ];
}

/** 入金先: assets and liabilities (例: 売掛金). 支払元: liabilities (例: 未払費用). Same exclusions. */
function counterpartAccounts(
  type: FlowType,
  accounts: readonly Account[],
  walletAccountIds: ReadonlySet<string>,
): Account[] {
  return accounts.filter(
    (account) =>
      !isReservedAccount(account, walletAccountIds) &&
      (account.kind === "liability" || (type === "income" && account.kind === "asset")),
  );
}

/** A tax category the form can default to: one of its direction, or outside the tax. */
function fitsDirection(code: string | null | undefined, direction: TaxDirection): code is string {
  if (!code) return false;
  const category = getTaxCategory(code);
  return Boolean(category && (category.direction === direction || category.direction === "none"));
}

/** First values of the form; a 科目・税区分・セグメント given here counts as chosen (no defaults over it). */
export interface SimpleEntryInitial {
  entryDate?: string;
  /** 3-digit grouping. */
  amount?: string;
  partnerId?: string;
  /** `wallet:<id>` / `account:<id>`. */
  counterpart?: string;
  accountId?: string;
  /** The reading's candidate: after the partner's, and not counted as chosen. */
  suggestedAccountId?: string;
  taxCategoryCode?: string;
  /** `taxCategoryCode` is a 定期取引's setting, read on the date of the transaction. */
  taxByDefault?: boolean;
  /** 8 or 1 when the document itself says so. */
  evidenceFoodRate?: number | null;
  /** The unmatched read or saved free-text vendor name; shown as a candidate, never auto-created. */
  partnerNameCandidate?: string;
  registrationNumberPresent?: boolean;
  descriptionTruncated?: boolean;
  documentId?: string;
  documentName?: string;
  memoTagIds?: string[];
  schedule?: ExpenseScheduleInput | undefined;
  detailLines?: {
    schedule?: ExpenseScheduleInput | undefined;
    accountId: string;
    amount: string;
    taxCategoryCode: string;
    segmentId?: string;
    memoTagIds?: string[];
  }[];
  segmentId?: string;
  description?: string;
}

export type GuidedExpensePayment = {
  kind: "company" | "cash" | "owner" | "unpaid";
  walletId?: string;
  requestId?: string;
};

export function SimpleEntryForm({
  deal,
  type,
  options,
  candidates,
  today,
  initial,
  linkDocument,
  guidedPayment,
  waitResolution,
  returnNext,
  completedHref,
  initialTiming = "settled",
  evidenceChoices = [],
  onEvidenceChange,
  assetLimits = [],
  initialAssetDecision,
  lateEvidence,
  nextHref,
}: {
  deal?: DocumentDeal | null;
  type: FlowType;
  options: EntryFormOptions;
  /** The recent accounts and partners, and each partner's last 収入 / 支出 (11 §4.7). */
  candidates: EntryCandidates;
  today: CalendarDate;
  /**
   * First values from 「この証憑から取引を登録」 (date, amount, partner, memo, tax hint) or
   * 「テンプレートから」 (21-cashflow §10.7: the recurring item's wallet, account, tax, partner,
   * segment, amount, name).
   */
  initial?: SimpleEntryInitial;
  /** The document to link to the entry once it is registered (13 §4). */
  linkDocument?: { id: string; name: string };
  /** The five-route expense screen fixes the payment method chosen above the form. */
  guidedPayment?: GuidedExpensePayment;
  waitResolution?: Pick<ExpenseWaitDraft, "id" | "documentId" | "updatedAt">;
  returnNext?: string;
  completedHref?: string;
  initialTiming?: "settled" | "later";
  evidenceChoices?: readonly ExpenseFormOptions["inboxDocuments"][number][];
  onEvidenceChange?: (evidence: ExpenseEvidenceSelection | null) => void;
  assetLimits?: Readonly<Awaited<ReturnType<typeof loadExpenseAssetLimits>>>;
  initialAssetDecision?: ExpenseAssetDecision;
  /** A reading that finished while the form was open: it fills what has not been changed. */
  lateEvidence?: ExpenseEvidenceSelection | null;
  /** 続けて記録: the next document, opened once this one is recorded. */
  nextHref?: string | undefined;
}) {
  const [dealId, setDealId] = useState("");
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const text = TEXT[type];

  const lookups = useMemo(() => {
    const walletAccountIds = walletAccountIdsOf(options.wallets);
    const choices = accountChoices(type, options.accounts, walletAccountIds);
    return {
      choices,
      choiceIds: new Set(choices.map((account) => account.id)),
      counterAccounts: counterpartAccounts(type, options.accounts, walletAccountIds),
      accounts: new Map(options.accounts.map((account) => [account.id, account])),
      wallets: new Map(options.wallets.map((wallet) => [wallet.id, wallet])),
      partners: new Map(options.partners.map((partner) => [partner.id, partner])),
      taxCodes: new Set(options.taxCategories.map((category) => category.code)),
      segmentIds: new Set(options.segments.map((segment) => segment.id)),
    };
  }, [type, options]);

  /**
   * Fills the fields the owner has not chosen (11 §4): the partner's last 収入 / 支出 (as a whole,
   * while its account is offered and in place), then the partner's defaults, then the account's
   * (and the wallet's segment). The order of 明細の推定 (15 §4, steps 3–5).
   */
  function withDefaults(
    draft: Draft,
    edited: Edited,
    taxSource: TaxSource,
    suggestion: string | undefined,
  ): Draft {
    const partner = lookups.partners.get(draft.partnerId);
    const preset = draft.partnerId ? candidates.partnerPresets[draft.partnerId]?.[type] : undefined;
    const usablePreset = preset && lookups.choiceIds.has(preset.accountId) ? preset : undefined;
    const accountId = edited.accountId
      ? draft.accountId
      : ([usablePreset?.accountId, partner?.defaultAccountId, suggestion].find(
          (candidate): candidate is string =>
            Boolean(candidate && lookups.choiceIds.has(candidate)),
        ) ?? draft.accountId);
    const last = usablePreset?.accountId === accountId ? usablePreset : undefined;
    const account = lookups.accounts.get(accountId);
    const wallet = draft.counterpart.startsWith("wallet:")
      ? lookups.wallets.get(draft.counterpart.slice("wallet:".length))
      : undefined;
    const exempt = fiscalYearOn(draft.entryDate, options.fiscalYears)?.consumptionTax === "exempt";
    const tax = (
      exempt
        ? [account?.defaultTaxCategoryCode]
        : [last?.taxCategoryCode, partner?.defaultTaxCategoryCode, account?.defaultTaxCategoryCode]
    ).find(
      (code) =>
        fitsDirection(code, text.direction) &&
        !bookOnlyPurchase(code) &&
        lookups.taxCodes.has(code),
    );
    const segment = [
      last?.segmentId,
      partner?.defaultSegmentId,
      account?.defaultSegmentId,
      wallet?.defaultSegmentId,
    ].find((segmentId) => Boolean(segmentId && lookups.segmentIds.has(segmentId)));
    const taxCategoryCode = expenseTaxCategory({
      exempt,
      resumed: Boolean(waitResolution),
      source: taxSource,
      defaults: tax,
      defaultsOrigin: !exempt && tax === last?.taxCategoryCode ? last?.entryDate : undefined,
      fallback: text.defaultTax,
      date: draft.entryDate,
      accountCode: account?.code,
    });
    return {
      ...draft,
      accountId,
      taxCategoryCode,
      segmentId: edited.segmentId ? draft.segmentId : (segment ?? ""),
    };
  }

  const initialEdited: Edited = {
    accountId: Boolean(initial?.accountId),
    segmentId: Boolean(initial?.segmentId),
  };
  // Opened from a document, the initial 税区分 is that document's; a saved draft keeps its own.
  const openedFromDocument =
    type === "expense" && Boolean(linkDocument ?? initial?.documentId) && !waitResolution;
  const initialTaxSource: TaxSource = {
    own: openedFromDocument ? undefined : initial?.taxCategoryCode,
    ownByDefault: initial?.taxByDefault,
    evidence:
      type === "expense"
        ? {
            registrationNumberPresent: initial?.registrationNumberPresent,
            proposal: openedFromDocument ? initial?.taxCategoryCode : null,
            foodRate: initial?.evidenceFoodRate,
          }
        : undefined,
  };
  const fixedWalletCounterpart = guidedPayment?.walletId
    ? `wallet:${guidedPayment.walletId}`
    : undefined;
  const edited = useRef<Edited>(initialEdited);
  const taxSource = useRef<TaxSource>(initialTaxSource);
  const [taxEvidence, setTaxEvidence] = useState(initialTaxSource.evidence);
  const suggestion = useRef(initial?.suggestedAccountId);
  const [suggestedAccountId, setSuggestedAccountId] = useState(initial?.suggestedAccountId);
  const [accountByHand, setAccountByHand] = useState(initialEdited.accountId);
  /** What a late reading leaves alone: changed here, or given when the form opened. */
  const touched = useRef(new Set<ReadingField>());
  const given = useRef(
    new Set(
      (["entryDate", "amount", "partnerId", "description"] as const).filter(
        (key) => initial?.[key],
      ),
    ),
  );
  function changeTaxSource(next: TaxSource) {
    taxSource.current = next;
    setTaxEvidence(next.evidence);
  }
  const initialDate = defaultEntryDateWithReason(today, options.fiscalYears);
  const [draft, setDraft] = useState<Draft>(() =>
    withDefaults(
      {
        entryDate: initial?.entryDate ?? initialDate.date,
        externalNumber: "",
        duplicateReason: "",
        description: initial?.description ?? "",
        counterpart:
          fixedWalletCounterpart ??
          defaultSimpleEntryCounterpart(options.wallets, initial?.counterpart),
        accountId: initial?.accountId ?? "",
        amount: initial?.amount ?? "",
        taxCategoryCode: initial?.taxCategoryCode || text.defaultTax,
        segmentId: initial?.segmentId ?? "",
        partnerId: initial?.partnerId ?? "",
        memoTagIds: initial?.memoTagIds ?? [],
      },
      initialEdited,
      initialTaxSource,
      initial?.suggestedAccountId,
    ),
  );
  const [timing, setTiming] = useState<"settled" | "later">(
    guidedPayment?.kind === "unpaid" ? "later" : initialTiming,
  );
  const later = timing === "later";
  const [dueDate, setDueDate] = useState("");
  const [schedule, setSchedule] = useState<ExpenseScheduleInput | undefined>(initial?.schedule);
  const [assetDraft, setAssetDraft] = useState<AssetDraft>(() => {
    const decision = initialAssetDecision;
    if (!decision) return {};
    if (decision.kind === "keep")
      return {
        kind: "keep",
        reason: decision.reason,
        other: typeof decision.other === "string" ? decision.other : "",
      };
    return {
      kind: decision.kind,
      companyEligible: decision.kind === "special",
      accountId: typeof decision.accountId === "string" ? decision.accountId : undefined,
      name: typeof decision.name === "string" ? decision.name : undefined,
      inServiceDate:
        typeof decision.inServiceDate === "string" ? decision.inServiceDate : undefined,
      life:
        decision.kind === "life" && typeof decision.life === "number"
          ? String(decision.life)
          : undefined,
    };
  });
  const [details, setDetails] = useState<Detail[]>(() =>
    (initial?.detailLines ?? []).map((line, key) => {
      const amount = parseYenInput(line.amount, { allowNegative: true });
      const deduction = amount !== null && amount < 0n;
      return {
        key,
        deduction,
        schedule: line.schedule,
        accountId: line.accountId,
        amount: amount === null ? line.amount : (deduction ? -amount : amount).toString(),
        taxCategoryCode: line.taxCategoryCode,
        segmentId: line.segmentId ?? "",
        memoTagIds: line.memoTagIds ?? [],
      };
    }),
  );
  const nextDetail = useRef(initial?.detailLines?.length ?? 0);

  function addDetail(deduction: boolean) {
    const key = nextDetail.current++;
    setDirty(true);
    setDetails((rows) => [
      ...rows,
      {
        key,
        deduction,
        accountId: "",
        amount: "",
        taxCategoryCode: text.defaultTax,
        segmentId: draft.segmentId,
        memoTagIds: [],
      },
    ]);
  }

  function changeDetail(key: number, patch: Partial<Detail>) {
    const index = details.findIndex((row) => row.key === key);
    setDirty(true);
    setDetails((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    settle(Object.keys(patch).map((field) => `detailLines.${index}.${field}`));
  }

  const year = fiscalYearOn(draft.entryDate, options.fiscalYears);
  /** `details` keeps what was chosen; these are shown, previewed and registered. */
  const bookedDetails = details.map((row) => {
    const taxCategoryCode = row.taxByDefault
      ? taxCategoryCodeOn(row.taxCategoryCode, {
          date: draft.entryDate,
          origin: "default",
          accountCode: lookups.accounts.get(row.accountId)?.code,
          evidenceRate: taxEvidence?.foodRate,
        })
      : row.taxCategoryCode;
    return {
      ...row,
      taxCategoryCode: row.deduction
        ? taxCategoryCode
        : bookedTaxCategory(taxCategoryCode, {
            exempt: year?.consumptionTax === "exempt",
            evidence: taxEvidence,
          }),
    };
  });

  /** The date's problem is told once the date is changed (11 §4: none on opening). */
  const [dateChanged, setDateChanged] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  /** Linked to the first entry registered here only (続けて登録 does not link it again). */
  const [pendingLink, setPendingLink] = useState(linkDocument ?? null);
  /** Opened to record one document: there is no blank form to go on with. */
  const [fromDocument] = useState(Boolean(guidedPayment && linkDocument));
  const [evidenceHints, setEvidenceHints] = useState({
    partnerNameCandidate: initial?.partnerNameCandidate,
    registrationNumberPresent: initial?.registrationNumberPresent,
    descriptionTruncated: initial?.descriptionTruncated,
  });
  const [requestId] = useState(() => guidedPayment?.requestId ?? globalThis.crypto.randomUUID());
  const [wait, setWait] = useState<ExpenseWaitListRow | null>(null);
  const [matched, setMatched] = useState<{
    entryId: string;
    entryNo: number;
    waitId: string;
  } | null>(null);
  const [undoSeconds, setUndoSeconds] = useState(0);
  const [flowMessage, setFlowMessage] = useState<string | null>(null);
  const guidedExpense = Boolean(guidedPayment && type === "expense");
  const [detailsOpen, setDetailsOpen] = useState(!guidedPayment);
  const [dirty, setDirty] = useState(false);
  const navigation = useDraftNavigation(dirty);

  /** Takes the errors of the corrected fields away. */
  function settle(fields: readonly string[]) {
    setError((current) => withoutFieldErrors(current, fields));
  }

  /** Shows the errors of a save; 詳細 opens when one of them is inside it. */
  function showError(result: ActionError) {
    setError(result);
    const inside = (field: string) =>
      field === "taxCategoryCode" ||
      field === "memoTagIds" ||
      field.startsWith("detailLines") ||
      (field === "segmentId" && !guidedExpense);
    if (Object.keys(result.fieldErrors).some(inside)) setDetailsOpen(true);
  }

  useEffect(() => {
    if (!matched) return;
    const deadline = Date.now() + 5_000;
    const timer = window.setInterval(() => {
      const left = Math.max(0, deadline - Date.now());
      setUndoSeconds(Math.ceil(left / 1_000));
      if (left <= 0) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [matched]);

  /**
   * `stale`: a candidate that no longer holds, taken out unless it was chosen. `keepDescription`:
   * the 摘要 the person changed is not filled from the partner and the account.
   */
  function change(
    patch: Partial<Draft>,
    by?: keyof Edited,
    stale?: string,
    keepDescription = false,
    automatic = false,
  ) {
    if (!automatic) setDirty(true);
    if (patch.accountId !== undefined && patch.accountId !== draft.accountId) {
      setAssetDraft({});
      setSchedule(undefined);
    }

    settle(Object.keys(patch));
    const nextEdited = by ? { ...edited.current, [by]: true } : edited.current;
    edited.current = nextEdited;
    if (by === "accountId") setAccountByHand(true);
    const nextTaxSource = taxSource.current;
    const nextSuggestion = suggestion.current;
    setDraft((current) => {
      const base =
        stale && !nextEdited.accountId && current.accountId === stale
          ? { ...current, accountId: "" }
          : current;
      const next = withDefaults({ ...base, ...patch }, nextEdited, nextTaxSource, nextSuggestion);
      if (
        !keepDescription &&
        type === "expense" &&
        guidedPayment &&
        ("partnerId" in patch || "accountId" in patch)
      ) {
        next.description = defaultExpenseDescription(
          next.description,
          lookups.partners.get(next.partnerId)?.name,
          lookups.accounts.get(next.accountId)?.name,
        );
      }
      return next;
    });
  }

  /** A change typed or chosen by the person. */
  function typed(field: ReadingField, value: string) {
    if (value !== draft[field]) touched.current.add(field);
    change({ [field]: value });
  }

  /** Returns the candidate being replaced. */
  function changeSuggestion(next: string | undefined) {
    const previous = suggestion.current;
    suggestion.current = next;
    setSuggestedAccountId(next);
    return previous === next ? undefined : previous;
  }

  const fillFromReading = useEffectEvent((evidence: ExpenseEvidenceSelection) => {
    if (pendingLink?.id !== evidence.id) return;
    const patch = lateReadingPatch(evidence, {
      keep: new Set([...touched.current, ...given.current]),
      partnerIds: new Set(
        options.partners.filter((partner) => partner.isActive).map((partner) => partner.id),
      ),
      descriptionMax: 200,
    });
    setEvidenceHints((hints) => ({
      partnerNameCandidate: touched.current.has("partnerId")
        ? hints.partnerNameCandidate
        : (evidence.partnerName ?? hints.partnerNameCandidate),
      registrationNumberPresent: evidence.registrationNumberPresent ?? undefined,
      descriptionTruncated:
        patch.description !== undefined && (evidence.description?.length ?? 0) > 200,
    }));
    changeTaxSource({ ...taxSource.current, evidence: selectedEvidenceTax(evidence) });
    change(
      patch,
      undefined,
      changeSuggestion(evidence.suggestedAccountId ?? undefined),
      touched.current.has("description"),
      true,
    );
    if (patch.entryDate) setDateChanged(true);
  });
  const filled = useRef(lateEvidence);
  useEffect(() => {
    if (!lateEvidence || filled.current === lateEvidence) return;
    filled.current = lateEvidence;
    fillFromReading(lateEvidence);
  }, [lateEvidence]);

  async function selectEvidence(documentId: string) {
    setDirty(true);
    if (!documentId) {
      setPendingLink(null);
      onEvidenceChange?.(null);
      setEvidenceHints((hints) => ({ ...hints, registrationNumberPresent: undefined }));
      changeTaxSource({ ...taxSource.current, evidence: undefined });
      change({}, undefined, changeSuggestion(undefined));
      return;
    }
    const result = await loadExpenseEvidenceAction(documentId);
    if (!result.ok) {
      showError(result);
      return;
    }
    const evidence = result.data;
    const partnerId =
      evidence.partnerId &&
      options.partners.some((partner) => partner.id === evidence.partnerId && partner.isActive)
        ? evidence.partnerId
        : "";
    setError(null);
    setPendingLink({ id: evidence.id, name: evidence.title });
    onEvidenceChange?.(evidence);
    setEvidenceHints({
      partnerNameCandidate: partnerId ? undefined : (evidence.partnerName ?? undefined),
      registrationNumberPresent: evidence.registrationNumberPresent ?? undefined,
      descriptionTruncated: evidence.description !== null && evidence.description.length > 200,
    });
    const amount = evidence.amount === null ? null : BigInt(evidence.amount);
    changeTaxSource({ ...taxSource.current, evidence: selectedEvidenceTax(evidence) });
    given.current.clear();
    change(
      {
        ...(evidence.txnDate && !waitResolution ? { entryDate: evidence.txnDate } : {}),
        ...(amount !== null && amount > 0n ? { amount: formatYenInput(amount) } : {}),
        partnerId,
        ...(evidence.description ? { description: evidence.description.slice(0, 200) } : {}),
      },
      undefined,
      changeSuggestion(evidence.suggestedAccountId ?? undefined),
    );
    if (evidence.txnDate) setDateChanged(true);
  }

  async function persistWaitingExpense(): Promise<ExpenseWaitListRow | null> {
    if (!guidedPayment?.walletId) return null;
    const form = {
      type: "expense",
      ...draft,
      schedule,
      counterpart: `wallet:${guidedPayment.walletId}`,
      timing: "settled",
      dueDate: "",
      documentId: pendingLink?.id ?? "",
      detailLines: bookedDetails.map(detailValues),
      assetDecision,
    };
    const saved = await saveExpenseWaitAction({
      requestId,
      walletId: guidedPayment.walletId,
      form,
      partnerName: evidenceHints.partnerNameCandidate ?? null,
      documentId: pendingLink?.id ?? null,
    });
    if (!saved.ok) {
      showError(saved);
      return null;
    }
    setDirty(false);
    const loaded = await loadExpenseWaitCandidatesAction(saved.data.id);
    if (!loaded.ok || !loaded.data) {
      setFlowMessage(loaded.ok ? "待機中に保存しました" : loaded.error);
      return null;
    }
    setError(null);
    setWait(loaded.data);
    return loaded.data;
  }

  function saveWaitingExpense() {
    if (!guidedPayment?.walletId) return;
    setFlowMessage(null);
    startTransition(async () => {
      const loaded = await persistWaitingExpense();
      if (!loaded) return;
      if (!loaded.candidates.length) {
        toast("明細待ちとして保存しました");
        router.push(nextHref ?? completedHref ?? "/actions?category=waiting");
      } else setFlowMessage("照合できる明細があります");
    });
  }

  function matchWaitingExpense(statementId: string) {
    if (!wait) return;
    setFlowMessage(null);
    startTransition(async () => {
      const latest = await persistWaitingExpense();
      if (!latest) return;
      if (!latest.candidates.some((candidate) => candidate.id === statementId)) {
        setFlowMessage("入力内容を保存済み · 明細候補を更新");
        return;
      }
      const result = await registerExpenseWaitFromStatementAction(latest.id, statementId);
      if (!result.ok) {
        showError(result);
        return;
      }
      setWait(null);
      setMatched({
        entryId: result.data.entryId,
        entryNo: result.data.entryNo,
        waitId: latest.id,
      });
      setUndoSeconds(5);
      setFlowMessage(`仕訳 ${entryNo(result.data.entryNo)} で記録しました`);
    });
  }

  function undoWaitingMatch() {
    if (!matched || undoSeconds < 1) return;
    const { waitId } = matched;
    startTransition(async () => {
      const result = await undoExpenseWaitMatchAction(waitId);
      if (!result.ok) {
        showError(result);
        return;
      }
      const loaded = await loadExpenseWaitCandidatesAction(waitId);
      setMatched(null);
      setUndoSeconds(0);
      setWait(loaded.ok ? loaded.data : null);
      setFlowMessage(`仕訳 ${entryNo(result.data.reversalNo)} を反対仕訳で取り消しました`);
    });
  }

  const fieldError = (field: keyof Draft | "dueDate") => error?.fieldErrors[field];
  const assetAccounts = options.accounts.filter(
    (account) => account.isActive && isDepreciableAccount(account),
  );
  const entryAccount = lookups.accounts.get(draft.accountId);
  const assetAmount = parseYenInput(draft.amount);
  let assetCost: bigint | null = null;
  if (type === "expense" && year && assetAmount !== null && isCalendarDate(draft.entryDate)) {
    try {
      assetCost = splitTaxInclusive(assetAmount, draft.taxCategoryCode, draft.entryDate, {
        accountingMethod: year.accountingMethod,
        taxRules: options.taxRules,
      }).amount;
    } catch {
      // The tax error is shown by the transaction form.
    }
  }
  const assetReview =
    !schedule &&
    entryAccount &&
    assetCost !== null &&
    assetAccounts.length > 0 &&
    isCalendarDate(draft.entryDate) &&
    suggestsFixedAsset(entryAccount, assetCost);
  const assetSupplies = Boolean(entryAccount && !isDepreciableAccount(entryAccount));
  const assetAccount = assetSupplies
    ? (assetAccounts.find((account) => account.id === assetDraft.accountId) ??
      assetAccounts.find((account) => account.code === EQUIPMENT_ACCOUNT_CODE) ??
      assetAccounts[0])
    : entryAccount;
  const assetName = assetDraft.name ?? (draft.description || pendingLink?.name || "").slice(0, 100);
  const inServiceDate = assetDraft.inServiceDate ?? draft.entryDate;
  const life = assetDraft.life ?? usefulLifeHint(assetName, assetAccount?.code ?? "");
  const serviceYear = fiscalYearOn(inServiceDate, options.fiscalYears);
  const limit = assetLimits.find(({ yearId }) => yearId === serviceYear?.id);
  const perAssetLimit = isCalendarDate(draft.entryDate)
    ? specialSmallAssetLimit(draft.entryDate)
    : null;
  const specialProblem =
    (isCalendarDate(inServiceDate) && specialSmallAssetLimit(inServiceDate) === null) ||
    perAssetLimit === null ||
    assetCost === null ||
    assetCost < SMALL_ASSET_LIMIT ||
    assetCost >= perAssetLimit
      ? "この取得日・取得価額は特例の対象外です。"
      : !limit
        ? "使い始めた日を含む会計期間を確かめてください。"
        : assetCost > limit.remaining
          ? `特例の残り ${formatYenDisplay(limit.remaining)} 円（上限 ${formatYenDisplay(limit.cap)} 円）を超えます。`
          : null;
  const canSpecial = !specialProblem && Boolean(assetDraft.companyEligible);
  const canLump =
    assetCost !== null && assetCost >= SMALL_ASSET_LIMIT && assetCost < LUMP_SUM_LIMIT;
  const chosenAssetKind = assetDraft.kind;
  const assetKind: AssetDecisionKind =
    chosenAssetKind &&
    (chosenAssetKind === "life" ||
      (chosenAssetKind === "special" && canSpecial) ||
      (chosenAssetKind === "lump" && canLump) ||
      (chosenAssetKind === "keep" && assetSupplies))
      ? chosenAssetKind
      : canSpecial
        ? "special"
        : "life";
  const assetFields = { accountId: assetAccount?.id ?? "", name: assetName, inServiceDate };
  // 明細待ち saves without one; a 収益・費用 line cannot be posted without (02 §1).
  const bookedAccount = assetReview && assetKind !== "keep" ? assetAccount : entryAccount;
  const segmentRequired =
    guidedPayment?.kind !== "company" &&
    (!bookedAccount || SEGMENT_REQUIRED_KINDS.has(bookedAccount.kind));
  const assetDecision = !assetReview
    ? undefined
    : assetKind === "keep"
      ? { kind: "keep", reason: assetDraft.reason, other: assetDraft.other ?? "" }
      : assetKind === "life"
        ? { ...assetFields, kind: "life", life: life ? Number(life) : null }
        : assetKind === "lump"
          ? { ...assetFields, kind: "lump" }
          : { ...assetFields, kind: "special", confirmed: true };
  const assetActionLabel = assetReview
    ? assetKind === "keep"
      ? "経費として記録"
      : "固定資産として記録"
    : null;
  // The same split the ledger makes (`splitTaxInclusive`): in tax-exclusive years the 仮受・仮払
  // line, which for a purchase without a qualified invoice is only the creditable share (経過措置).
  const taxNote = (() => {
    if (year?.consumptionTax === "exempt" || (schedule && schedule.taxTiming !== "at_payment"))
      return null;
    const amount = parseYenInput(draft.amount);
    if (amount === null || amount <= 0n || !isCalendarDate(draft.entryDate)) return null;
    let split: ReturnType<typeof splitTaxInclusive>;
    try {
      split = splitTaxInclusive(amount, draft.taxCategoryCode, draft.entryDate, {
        accountingMethod: year?.accountingMethod ?? "tax_inclusive",
        taxRules: options.taxRules,
      });
    } catch (problem) {
      const message =
        problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined;
      return {
        warn: true,
        text: message ?? "税率の規則が重なっています。設定 › 税区分 で確かめてください",
      };
    }
    const separate =
      split.taxLineAmount > 0n
        ? `（税抜経理: ${text.taxLine} ${formatYenDisplay(split.taxLineAmount)} 円の行を足します）`
        : "";
    return { warn: false, text: `うち消費税 ${formatYenDisplay(split.taxAmount)} 円${separate}` };
  })();

  const commonSegment = options.showSegments
    ? null
    : options.segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id;
  const preview = (() => {
    if (!isCalendarDate(draft.entryDate) || !year) return null;
    const amount = parseYenInput(draft.amount);
    if (amount === null || !draft.accountId) return null;
    const parts = bookedDetails.map(detailValues);
    const parsed = parts.flatMap((row) => {
      const value = parseYenInput(row.amount, { allowNegative: true });
      return value === null || !row.accountId
        ? []
        : [{ ...row, amount: value, segmentId: commonSegment ?? (row.segmentId || null) }];
    });
    if (parsed.length !== parts.length) return null;
    const [kind, counterpartId] = draft.counterpart.split(":");
    const counterpart: EntryCounterpart | null = !counterpartId
      ? null
      : kind === "wallet"
        ? { kind: "wallet", walletId: counterpartId }
        : { kind: "account", accountId: counterpartId };
    if (!later && !counterpart) return null;
    try {
      const context = {
        accountingMethod: year.accountingMethod,
        accounts: new Map(options.accounts.map((account) => [account.id, account])),
        wallets: new Map(options.wallets.map((wallet) => [wallet.id, wallet])),
        corporateSegmentId:
          options.segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? null,
        taxRules: options.taxRules,
      };
      const payment = prepaidPaymentDetail(
        { ...draft, amount, schedule },
        draft.entryDate,
        context,
      );
      const journal = buildDetailedSimpleEntry(
        {
          ...payment,
          accountId:
            assetReview && assetKind !== "keep" && assetAccount
              ? assetAccount.id
              : payment.accountId,
          type,
          entryDate: draft.entryDate,
          amount,
          counterpart: later ? null : counterpart,
          segmentId: commonSegment ?? (draft.segmentId || null),
          partnerId: draft.partnerId || null,
          detailLines: parsed.map((line) =>
            prepaidPaymentDetail(line, draft.entryDate as CalendarDate, context),
          ),
        },
        context,
      );
      return { lines: journal.lines };
    } catch (problem) {
      return {
        error: problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined,
      };
    }
  })();

  /** 続けて登録 (Enter on the button, Cmd+Enter) stays on the form; 登録して開く opens the entry. */
  function send(keepGoing: boolean) {
    if (
      assetReview &&
      assetKind === "keep" &&
      (!assetDraft.reason || (assetDraft.reason === "other" && !assetDraft.other?.trim()))
    ) {
      setFlowMessage("消耗品のままにする理由を選んでください");
      return;
    }
    if (
      assetReview &&
      assetKind !== "keep" &&
      (!assetName.trim() ||
        !isCalendarDate(inServiceDate) ||
        inServiceDate < draft.entryDate ||
        (assetKind === "life" && (!/^\d+$/.test(life) || Number(life) < 2 || Number(life) > 50)))
    ) {
      setFlowMessage("資産の名称、使い始めた日、償却に必要な耐用年数を確認してください");
      return;
    }
    setFlowMessage(null);
    if (guidedPayment?.kind === "company") {
      saveWaitingExpense();
      return;
    }
    const values = {
      type,
      ...draft,
      schedule,
      timing,
      dueDate: later ? dueDate : "",
      detailLines: bookedDetails.map(detailValues),
    };
    const method = guidedPayment?.kind;
    if (waitResolution && method) {
      startTransition(async () => {
        const { id, updatedAt, documentId } = waitResolution;
        const result = await recordExpenseWaitAction(
          { id, updatedAt },
          method,
          {
            ...values,
            documentId: pendingLink?.id ?? documentId ?? "",
          },
          assetDecision,
          dealId || undefined,
        );
        if (!result.ok) {
          showError(result);
          return;
        }
        setDirty(false);
        toast(`${entryNo(result.data.no)} を記録し、会社明細待ちを終了しました`, {
          link: result.data.openTradeId
            ? { href: `/expenses/payables/manual/${result.data.openTradeId}`, label: "支払を開く" }
            : { href: `/entries/${result.data.id}`, label: "仕訳を開く" },
        });
        router.replace(
          nextHref ??
            completedHref ??
            actionHref({
              category: "waiting",
              item: `wait:${id}`,
              ...(returnNext ? { next: returnNext } : {}),
            }),
        );
      });
      return;
    }
    startTransition(async () => {
      const result = await postSimpleEntryAction(
        values,
        pendingLink?.id,
        assetDecision,
        dealId || undefined,
      );
      if (!result.ok) {
        showError(result);
        return;
      }
      setError(null);
      setDirty(false);
      const no = entryNo(result.data.no);
      const onward = nextHref ?? completedHref;
      if (onward) {
        toast(`${no} を登録しました`, {
          link: { href: `/entries/${result.data.id}`, label: "仕訳を開く" },
        });
        router.push(onward);
        return;
      }
      if (result.data.openTradeId) {
        const target = type === "income" ? "/receivables" : "/payables";
        if (pendingLink) {
          setPendingLink(null);
          onEvidenceChange?.(null);
        }
        toast(pendingLink ? `${no} を登録し、証憑を紐づけました` : `${no} を登録しました`);
        router.push(`${target}?registered=${result.data.openTradeId}`);
        return;
      }
      const link = keepGoing ? { link: { href: `/entries/${result.data.id}`, label: "開く" } } : {};
      toast(pendingLink ? `${no} を登録し、証憑を紐づけました` : `${no} を登録しました`, link);
      if (pendingLink) {
        setPendingLink(null);
        onEvidenceChange?.(null);
      }
      if (keepGoing) {
        setDealId("");
        setDetails([]);
        setSchedule(undefined);
        setAssetDraft({});
        // The type, the date and the 支払元 / 入金先 stay; the rest starts over (11 §4.5).
        const none: Edited = { accountId: false, segmentId: false };
        edited.current = none;
        setAccountByHand(false);
        changeSuggestion(undefined);
        touched.current.clear();
        given.current.clear();
        const noTaxSource: TaxSource = {};
        changeTaxSource(noTaxSource);
        setDraft((current) =>
          withDefaults(
            {
              ...current,
              amount: "",
              description: "",
              externalNumber: "",
              duplicateReason: "",
              partnerId: "",
              accountId: "",
              taxCategoryCode: text.defaultTax,
              segmentId: "",
              memoTagIds: [],
            },
            none,
            noTaxSource,
            undefined,
          ),
        );
        document.getElementById(`${id}-partner`)?.focus();
      } else {
        router.push(`/entries/${result.data.id}`);
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(!later && !fromDocument);
  }

  // Errors of fields that are not drawn (the tags when there are none, the 税区分 of an exempt
  // year) go above the form.
  const alerts = formLevelErrors(error, (field) => {
    if (field === "dueDate") return later;
    if (field === "counterpart") return !later && !guidedPayment;
    if (field.endsWith("memoTagIds") && !options.memoTags.length) return false;
    if (field === "taxCategoryCode") return year?.consumptionTax !== "exempt";
    if (field.endsWith("segmentId")) return options.showSegments;
    return (
      FIELDS.has(field) ||
      /^detailLines\.\d+\.(accountId|amount|taxCategoryCode|segmentId|memoTagIds)$/.test(field)
    );
  });
  const wallets = options.wallets.filter((wallet) => wallet.isActive);
  const accountChoiceList = lookups.choices.map((account) => ({
    value: account.id,
    label: accountLabel(account, lookups.choices),
  }));
  const partnerChoiceList = options.partners.map((partner) => ({
    value: partner.id,
    label: partnerLabel(partner),
  }));

  if (matched) {
    return (
      <section
        className="flex max-w-3xl flex-col gap-3 rounded-card border border-border p-4"
        role="status"
      >
        <h2 className="text-base font-bold">経費を記録しました</h2>
        <p className="text-sm">照合済み · 仕訳 {entryNo(matched.entryNo)}</p>
        {undoSeconds > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
            <p className="text-sm">あと {undoSeconds} 秒間は登録直後の取消ができます</p>
            <Button variant="secondary" disabled={pending} onClick={undoWaitingMatch}>
              取り消す
            </Button>
          </div>
        ) : (
          <ButtonLink href={`/entries/${matched.entryId}`} size="sm">
            取引を開く
          </ButtonLink>
        )}
        {nextHref ? (
          <ButtonLink href={nextHref} variant="primary" className="min-h-11 self-start">
            次の証憑へ
          </ButtonLink>
        ) : null}
        <FormAlerts messages={alerts} />
      </section>
    );
  }

  const dateFields = (
    <>
      <DateField
        id={`${id}-date`}
        label={later ? "発生日" : "日付"}
        value={draft.entryDate}
        onChange={(entryDate) => {
          setDateChanged(true);
          typed("entryDate", entryDate);
        }}
        fiscalYears={options.fiscalYears}
        error={fieldError("entryDate")}
        help={
          !dateChanged && !initial?.entryDate && !waitResolution
            ? entryDateHelp(initialDate, draft.entryDate)
            : undefined
        }
        periodHint={Boolean(waitResolution) || dateChanged}
        readOnly={Boolean(waitResolution)}
      />
      {later ? (
        <FormField
          label={type === "income" ? "入金期日" : "支払期日"}
          htmlFor={`${id}-due`}
          required
          error={fieldError("dueDate")}
        >
          <Input
            id={`${id}-due`}
            type="date"
            min={draft.entryDate}
            value={dueDate}
            onChange={(event) => {
              setDueDate(event.currentTarget.value);
              settle(["dueDate"]);
            }}
          />
        </FormField>
      ) : (
        <>
          {guidedPayment?.kind === "cash" || guidedPayment?.kind === "owner" ? (
            <FormField label="支払元" htmlFor={`${id}-fixed-counterpart`}>
              <Input
                id={`${id}-fixed-counterpart`}
                readOnly
                value={(() => {
                  const wallet = wallets.find((item) => item.id === guidedPayment.walletId);
                  return wallet ? walletLabel(wallet) : "口座未登録";
                })()}
              />
            </FormField>
          ) : !guidedPayment ? (
            <FormField
              label={text.counterpart}
              htmlFor={`${id}-counterpart`}
              required
              error={fieldError("counterpart")}
            >
              <Select
                id={`${id}-counterpart`}
                value={draft.counterpart}
                onChange={(event) => change({ counterpart: event.currentTarget.value })}
              >
                {draft.counterpart === "" ? <option value="">選んでください</option> : null}
                {wallets.length > 0 ? (
                  <optgroup label="口座">
                    {wallets.map((wallet) => (
                      <option key={wallet.id} value={`wallet:${wallet.id}`}>
                        {walletLabel(wallet)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                <optgroup label="科目">
                  {lookups.counterAccounts.map((account) => (
                    <option key={account.id} value={`account:${account.id}`}>
                      {accountLabel(account)}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </FormField>
          ) : null}
          {!guidedPayment &&
          type === "expense" &&
          !["cash", "owner"].every((kind) =>
            options.wallets.some((wallet) => wallet.kind === kind && wallet.isActive),
          ) ? (
            <DefaultWalletsButton
              variant="secondary"
              onCreated={({ cashWalletId }) => change({ counterpart: `wallet:${cashWalletId}` })}
            />
          ) : null}
        </>
      )}
    </>
  );
  const partnerFields = (
    <>
      <FormField
        label="取引先"
        htmlFor={`${id}-partner`}
        required={later}
        error={fieldError("partnerId")}
      >
        <Select
          id={`${id}-partner`}
          value={draft.partnerId}
          onChange={(event) => typed("partnerId", event.currentTarget.value)}
        >
          <option value="">なし</option>
          <ChoiceOptions choices={partnerChoiceList} recent={candidates.recentPartnerIds} />
        </Select>
      </FormField>
      {evidenceHints.partnerNameCandidate && !draft.partnerId ? (
        <p className="-mt-3 text-[12px] text-muted">
          取引先候補: {evidenceHints.partnerNameCandidate}
        </p>
      ) : null}
    </>
  );
  const candidateAccount = accountFromReading({
    byHand: accountByHand,
    accountId: draft.accountId,
    suggestion: suggestedAccountId,
    preferred: [
      candidates.partnerPresets[draft.partnerId]?.[type]?.accountId,
      lookups.partners.get(draft.partnerId)?.defaultAccountId,
    ],
  });
  const accountField = (
    <>
      <FormField
        help={candidateAccount ? "読み取りの候補" : undefined}
        label={guidedPayment && type === "expense" ? "何に使った（科目）" : text.account}
        htmlFor={`${id}-account`}
        required
        error={fieldError("accountId")}
      >
        {type === "expense" ? (
          <AccountAutocomplete
            id={`${id}-account`}
            accounts={lookups.choices}
            value={draft.accountId}
            recent={candidates.recentAccounts.expense}
            error={fieldError("accountId")}
            onChange={(accountId) => change({ accountId }, "accountId")}
          />
        ) : (
          <Select
            id={`${id}-account`}
            value={draft.accountId}
            onChange={(event) => change({ accountId: event.currentTarget.value }, "accountId")}
          >
            <option value="">選んでください</option>
            <ChoiceOptions choices={accountChoiceList} recent={candidates.recentAccounts[type]} />
          </Select>
        )}
      </FormField>
    </>
  );
  const amountField = (
    <>
      <FormField
        label="金額（税込・円）"
        htmlFor={`${id}-amount`}
        required
        error={fieldError("amount")}
        help={taxNote && !taxNote.warn ? <span className="num">{taxNote.text}</span> : undefined}
      >
        <MoneyInput
          id={`${id}-amount`}
          value={draft.amount}
          onValueChange={(amount) => typed("amount", amount)}
        />
      </FormField>
    </>
  );
  const segmentField = options.showSegments ? (
    <FormField
      label="セグメント"
      htmlFor={`${id}-segment`}
      required={segmentRequired}
      error={fieldError("segmentId")}
    >
      <Select
        id={`${id}-segment`}
        value={draft.segmentId}
        onChange={(event) => change({ segmentId: event.currentTarget.value }, "segmentId")}
      >
        <option value="">{segmentRequired ? "選んでください" : "なし"}</option>
        {options.segments.map((segment) => (
          <option key={segment.id} value={segment.id}>
            {segment.isActive ? segment.name : `${segment.name}（無効）`}
          </option>
        ))}
      </Select>
    </FormField>
  ) : null;
  const descriptionField = (
    <>
      {type === "expense" && guidedPayment?.kind !== "company" ? (
        <NumberedEvidenceFields
          id={id}
          number={draft.externalNumber}
          reason={draft.duplicateReason}
          onChange={change}
          error={error}
        />
      ) : null}
      <FormField
        label="摘要"
        htmlFor={`${id}-description`}
        required
        error={fieldError("description")}
        help={evidenceHints.descriptionTruncated ? "先頭 200 字" : undefined}
        className="md:col-span-2"
      >
        <Input
          id={`${id}-description`}
          value={draft.description}
          maxLength={200}
          onChange={(event) => typed("description", event.currentTarget.value)}
        />
      </FormField>
    </>
  );

  const assetSection = (
    <>
      {type === "expense" && entryAccount?.kind === "expense" && (
        <ExpenseScheduleFields
          date={draft.entryDate}
          tax={draft.taxCategoryCode}
          value={schedule}
          onChange={(value) => {
            setDirty(true);
            setSchedule(value);
          }}
        />
      )}
      {assetReview && isCalendarDate(draft.entryDate) ? (
        <ExpenseAssetFields
          draft={assetDraft}
          update={(patch) => {
            setDirty(true);
            setAssetDraft((current) => ({ ...current, ...patch }));
          }}
          kind={assetKind}
          accounts={assetAccounts}
          accountId={assetFields.accountId}
          name={assetName}
          date={draft.entryDate}
          inServiceDate={inServiceDate}
          life={life}
          specialProblem={specialProblem}
          limit={limit}
          lump={canLump}
          supplies={assetSupplies}
        />
      ) : null}
    </>
  );

  return (
    <form
      onChangeCapture={() => setDirty(true)}
      onSubmit={submit}
      onKeyDown={entryFormKeyDown}
      noValidate
      className="flex max-w-3xl flex-col gap-4"
    >
      {pendingLink ? (
        <p className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-[14px] break-words">
          証憑「{pendingLink.name}」を紐づけて登録します
        </p>
      ) : null}
      {flowMessage ? (
        <p role="status" className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-sm">
          {flowMessage}
        </p>
      ) : null}
      <FormAlerts messages={alerts} />
      {!guidedPayment ? (
        <FormField label="入出金状況" htmlFor={`${id}-timing`} className="max-w-xs">
          <Select
            id={`${id}-timing`}
            value={timing}
            onChange={(event) => {
              setTiming(event.currentTarget.value === "later" ? "later" : "settled");
              setError(null);
            }}
          >
            <option value="settled">入出金済み</option>
            <option value="later">後日入出金</option>
          </Select>
        </FormField>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2">
        {guidedExpense ? (
          <>
            {amountField}
            {accountField}
            {assetSection}
            {dateFields}
            {partnerFields}
            {segmentField}
          </>
        ) : (
          <>
            {dateFields}
            {partnerFields}
            {accountField}
            {assetSection}
            {amountField}
          </>
        )}
        <DealField
          deal={guidedPayment?.kind === "company" ? null : deal}
          partnerId={draft.partnerId}
          value={dealId}
          onChange={setDealId}
        />
        {descriptionField}
      </div>
      <details
        open={detailsOpen}
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        className="rounded-card border border-border px-3 py-2"
      >
        <summary className="cursor-pointer text-sm font-bold">
          詳細（税区分・内訳・控除・仕訳プレビュー）
        </summary>
        <div className="mt-3 flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-2">
            {year?.consumptionTax === "exempt" ? null : (
              <FormField
                label="税区分"
                htmlFor={`${id}-tax`}
                required
                error={fieldError("taxCategoryCode")}
                help={(() => {
                  if (taxNote?.warn)
                    return <span className="font-bold text-warn">{taxNote.text}</span>;
                  if (evidenceHints.registrationNumberPresent === true)
                    return "登録番号 読み取り済み";
                  if (evidenceHints.registrationNumberPresent === false)
                    return "登録番号 未確認 · 原本を確認";
                  return undefined;
                })()}
              >
                <Select
                  id={`${id}-tax`}
                  value={draft.taxCategoryCode}
                  onChange={(event) => {
                    changeTaxSource({ ...taxSource.current, byHand: event.currentTarget.value });
                    change({});
                  }}
                >
                  <TaxCategoryOptions
                    categories={options.taxCategories}
                    first={text.direction}
                    bookOnly={{
                      date: draft.entryDate,
                      year,
                      gross: assetAmount ?? 0n,
                      selected: draft.taxCategoryCode,
                    }}
                  />
                </Select>
              </FormField>
            )}
            {guidedExpense ? null : segmentField}
            <TagsField
              idPrefix={id}
              tags={options.memoTags}
              value={draft.memoTagIds}
              onChange={(memoTagIds) => change({ memoTagIds })}
              error={fieldError("memoTagIds")}
            />
          </div>
          {bookedDetails.map((row, index) => {
            const prefix = `${id}-detail-${row.key}`;
            const problem = (field: keyof Detail) =>
              error?.fieldErrors[`detailLines.${index}.${field}`];
            return (
              <fieldset
                key={row.key}
                className="grid min-w-0 gap-4 rounded-card border border-border p-3 md:grid-cols-2"
              >
                <legend className="px-1 text-[13px] font-bold">
                  {row.deduction ? "控除" : "内訳"} {index + 2}
                </legend>
                <FormField
                  label={text.account}
                  htmlFor={`${prefix}-account`}
                  required
                  error={problem("accountId")}
                >
                  <Select
                    id={`${prefix}-account`}
                    value={row.accountId}
                    onChange={(event) => {
                      const accountId = event.currentTarget.value;
                      const account = lookups.choices.find((choice) => choice.id === accountId);
                      changeDetail(row.key, {
                        accountId,
                        schedule: undefined,
                        ...(account?.defaultTaxCategoryCode
                          ? { taxCategoryCode: account.defaultTaxCategoryCode, taxByDefault: true }
                          : {}),
                        segmentId: account?.defaultSegmentId ?? row.segmentId,
                      });
                    }}
                  >
                    <option value="">選んでください</option>
                    <ChoiceOptions choices={accountChoiceList} />
                  </Select>
                </FormField>
                <FormField
                  label={row.deduction ? "控除額（税込・円）" : "金額（税込・円）"}
                  htmlFor={`${prefix}-amount`}
                  required
                  error={problem("amount")}
                >
                  <MoneyInput
                    id={`${prefix}-amount`}
                    value={row.amount}
                    onValueChange={(amount) => changeDetail(row.key, { amount })}
                  />
                </FormField>
                <FormField
                  label="税区分"
                  htmlFor={`${prefix}-tax`}
                  required
                  error={problem("taxCategoryCode")}
                >
                  <Select
                    id={`${prefix}-tax`}
                    value={row.taxCategoryCode}
                    onChange={(event) =>
                      changeDetail(row.key, {
                        taxCategoryCode: event.currentTarget.value,
                        taxByDefault: false,
                      })
                    }
                  >
                    <TaxCategoryOptions
                      categories={options.taxCategories}
                      first={text.direction}
                      bookOnly={{
                        date: draft.entryDate,
                        year,
                        gross: assetAmount ?? 0n,
                        selected: row.taxCategoryCode,
                      }}
                    />
                  </Select>
                </FormField>
                {options.showSegments ? (
                  <FormField
                    label="セグメント"
                    htmlFor={`${prefix}-segment`}
                    error={problem("segmentId")}
                  >
                    <Select
                      id={`${prefix}-segment`}
                      value={row.segmentId}
                      onChange={(event) =>
                        changeDetail(row.key, { segmentId: event.currentTarget.value })
                      }
                    >
                      <option value="">なし</option>
                      {options.segments.map((segment) => (
                        <option key={segment.id} value={segment.id}>
                          {segment.name}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                ) : null}
                <TagsField
                  idPrefix={prefix}
                  tags={options.memoTags}
                  value={row.memoTagIds}
                  error={problem("memoTagIds")}
                  onChange={(memoTagIds) => changeDetail(row.key, { memoTagIds })}
                />
                {type === "expense" &&
                  !row.deduction &&
                  options.accounts.find((account) => account.id === row.accountId)?.kind ===
                    "expense" && (
                    <div className="min-w-0 md:col-span-2">
                      <ExpenseScheduleFields
                        date={draft.entryDate}
                        tax={row.taxCategoryCode}
                        value={row.schedule}
                        onChange={(schedule) => changeDetail(row.key, { schedule })}
                      />
                    </div>
                  )}
                <div className="flex justify-end md:col-span-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${row.deduction ? "控除" : "内訳"} ${index + 2} を削除`}
                    onClick={() => {
                      setDirty(true);
                      setDetails((rows) => rows.filter((item) => item.key !== row.key));
                    }}
                  >
                    削除
                  </Button>
                </div>
              </fieldset>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={details.length >= SIMPLE_DETAIL_LIMIT}
              onClick={() => addDetail(false)}
            >
              内訳を追加
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={details.length >= SIMPLE_DETAIL_LIMIT}
              onClick={() => addDetail(true)}
            >
              控除を追加
            </Button>
          </div>
          {preview?.lines ? (
            <section aria-label="仕訳プレビュー" className="rounded-lg bg-surface-2 px-3 py-2">
              <h3 className="text-sm font-bold">仕訳プレビュー</h3>
              <ul className="mt-2 divide-y divide-border text-sm">
                {preview.lines.map((line, index) => {
                  const account = options.accounts.find(
                    (candidate) => candidate.id === line.accountId,
                  );
                  const subAccount = options.subAccounts.find(
                    (candidate) => candidate.id === line.subAccountId,
                  );
                  return (
                    <li
                      key={index}
                      className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-2 py-1.5"
                    >
                      <span className="text-muted">{line.side === "debit" ? "借方" : "貸方"}</span>
                      <span className="break-words">
                        {account?.name}
                        {subAccount ? `（${subAccount.name}）` : ""}
                      </span>
                      <span className="num text-right">{formatYenDisplay(line.amount)} 円</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : preview?.error ? (
            <p className="text-sm text-warn">{preview.error}</p>
          ) : null}
        </div>
      </details>
      {guidedPayment && !waitResolution?.documentId ? (
        <section aria-labelledby={`${id}-evidence`} className="flex flex-col gap-2">
          <h2 id={`${id}-evidence`} className="text-[12px] font-bold text-muted">
            証憑
          </h2>
          {pendingLink ? (
            <p className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-sm">
              「{pendingLink.name}」を経費に紐づけます
            </p>
          ) : null}
          <Uploader
            compact
            onSaved={(outcome) => {
              const documentId = outcome.saved[0] ?? outcome.duplicates[0];
              if (documentId) void selectEvidence(documentId);
            }}
          />
          {evidenceChoices.length ? (
            <FormField label="保存済みの証憑から選ぶ" htmlFor={`${id}-inbox`}>
              <Select
                id={`${id}-inbox`}
                value={
                  evidenceChoices.some((document) => document.id === pendingLink?.id)
                    ? (pendingLink?.id ?? "")
                    : ""
                }
                onChange={(event) => void selectEvidence(event.currentTarget.value)}
              >
                <option value="">選ばない</option>
                {evidenceChoices.map((document) => (
                  <option key={document.id} value={document.id}>
                    {[
                      document.originalName ?? document.kind,
                      document.txnDate,
                      document.amount === null ? null : `${formatYenDisplay(document.amount)} 円`,
                      document.partnerName,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          {pendingLink ? (
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              onClick={() => void selectEvidence("")}
            >
              証憑を外す
            </Button>
          ) : null}
        </section>
      ) : null}
      {guidedPayment?.kind === "company" && wait ? (
        <section
          className="rounded-card border border-border p-4"
          aria-labelledby={`${id}-wait-candidates`}
        >
          <h2 id={`${id}-wait-candidates`} className="font-bold">
            明細候補
          </h2>
          {wait.candidates.length ? (
            <ul className="mt-3 flex flex-col gap-2">
              {wait.candidates.map((candidate) => (
                <li
                  key={candidate.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-2 p-3"
                >
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-semibold">
                      {candidate.description}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-muted">
                      {candidate.txnDate.replaceAll("-", "/")} ·{" "}
                      {formatYenDisplay(BigInt(candidate.amount))} 円
                      {candidate.samePartner ? " · 取引先も一致" : ""}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    disabled={pending}
                    variant={wait.candidates.length === 1 ? "primary" : "secondary"}
                    onClick={() => matchWaitingExpense(candidate.id)}
                  >
                    この明細で記録
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">会社明細待ち</p>
          )}
          <div className="mt-3">
            <ButtonLink href="/actions?category=waiting" size="sm" variant="secondary">
              待機中の経費を開く
            </ButtonLink>
          </div>
          {nextHref ? (
            <ButtonLink href={nextHref} className="mt-3 min-h-11">
              次の証憑へ
            </ButtonLink>
          ) : null}
        </section>
      ) : null}
      {guidedPayment?.kind === "company" ? (
        <div className="flex justify-end border-t border-border pt-4">
          <Button
            type="submit"
            variant={wait?.candidates.length ? "secondary" : "primary"}
            disabled={pending}
            data-entry-continue=""
          >
            {pending ? "保存中…" : wait?.candidates.length ? "候補を更新" : "保存して明細と照合"}
          </Button>
        </div>
      ) : waitResolution ? (
        <div className="flex justify-end border-t border-border pt-4">
          <Button type="submit" variant="primary" disabled={pending} data-entry-continue="">
            {pending ? "記録中…" : (assetActionLabel ?? "選んだ支払方法で記録する")}
          </Button>
        </div>
      ) : later ? (
        <div className="flex justify-end border-t border-border pt-4">
          <Button type="submit" variant="primary" disabled={pending} data-entry-continue="">
            {pending
              ? "登録中…"
              : (assetActionLabel ??
                (type === "income" ? "登録して入金確認を開く" : "登録して支払を開く"))}
          </Button>
        </div>
      ) : fromDocument ? (
        <div className="flex justify-end border-t border-border pt-4">
          <Button type="submit" variant="primary" disabled={pending} data-entry-continue="">
            {pending ? "記録中…" : (assetActionLabel ?? (nextHref ? "記録して次へ" : "経費を記録"))}
          </Button>
        </div>
      ) : (
        <EntryFormActions
          pending={pending}
          onOpen={() => send(false)}
          {...(guidedPayment
            ? { openLabel: assetActionLabel ?? "経費を記録", continueLabel: "記録して次へ" }
            : {})}
        />
      )}
      <ConfirmDialog
        open={navigation.destination !== null}
        title="未保存の入力があります"
        confirmLabel="移動する"
        onCancel={navigation.cancelNavigation}
        onConfirm={() => {
          if (navigation.destination) router.push(navigation.destination);
          navigation.cancelNavigation();
        }}
      >
        <p>移動すると編集中の内容が失われます。</p>
      </ConfirmDialog>
    </form>
  );
}
