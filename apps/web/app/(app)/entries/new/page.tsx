import { documentDeal } from "@/lib/document-deals";
import { payrollVisibility } from "@/lib/authz";
import {
  getDocumentDetail,
  getJournalEntryDetail,
  buildReadingProposal,
  loadCardReceiptDefaults,
  expenseEvidenceDetails,
  getExpenseWaitDraft,
  isInventoryEntry,
  isMonthlyAdjustmentEntry,
  loadExpenseFormOptions,
  loadExpenseAssetLimits,
  expenseEvidenceProblem,
  listRecordableEvidenceIds,
  listRecurringEntryTemplates,
  listEntryTemplates,
  loadEntryCandidates,
  loadLastEvidencePayment,
  loadEntryFormOptions,
  previewVoucherCopyTax,
  todayInJapan,
  UNCLASSIFIED_ATTACHMENT_WHERE,
  VOUCHER_KINDS,
  type RecurringEntryTemplate,
} from "@niho-finance/db";
import {
  DOCUMENT_KIND_LABELS,
  formatYenInput,
  isCalendarDate,
  parseYenInput,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import Form from "next/form";
import { cache } from "react";
import { BOOKS } from "@/features/books-nav";
import { RECORD_TYPES, recordType } from "@/components/app-shell/record-items";
import { notFound, redirect } from "next/navigation";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { Button, ButtonLink } from "@/components/ui/button";
import { actionReturn } from "@/lib/action-center-view";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { currentUser } from "@/lib/authz";
import { actor } from "@/lib/actor";
import { isReadingPending } from "@/lib/documents/reading-summary";
import { evidenceFoodRate } from "@/lib/evidence-tax";
import { nextRecordHref, parseRecordQueue, recordDocumentHref } from "@/lib/record-queue";
import { EntryTypeSwitch } from "../_components/entry-type-switch";
import { ExpenseRecordFlow } from "../_components/expense-record-flow";
import { SimpleEntryForm, type SimpleEntryInitial } from "../_components/simple-entry-form";
import { TransferForm, type TransferInitial } from "../_components/transfer-form";
import { canCopyEntry } from "../_components/record-copy";
import { templateVoucherDraft, voucherDraft } from "../_components/voucher-draft";
import { VoucherForm } from "../_components/voucher-form";

const loadSaved = cache(async () =>
  (await listEntryTemplates(await db())).filter((item) => item.body),
);
const loadTemplates = cache(async () => listRecurringEntryTemplates(await db()));

async function recordTemplate(value: string | string[] | undefined) {
  const id = queryText(value, 64);
  return id ? ((await loadTemplates()).find((item) => item.recurringItemId === id) ?? null) : null;
}

export async function generateMetadata({
  searchParams,
}: PageProps<"/entries/new">): Promise<Metadata> {
  const { template, type, copy } = await searchParams;
  if (copy !== undefined) return { title: "コピーして記録" };
  if (queryText(template, 80)?.startsWith("entry:")) return { title: RECORD_TYPES.voucher.title };
  const selected = await recordTemplate(template);
  return { title: RECORD_TYPES[selected?.type ?? recordType(type)].title };
}

/** A query value (the first of a repeated key) of at most `max` characters, else `null`. */
function queryText(value: string | string[] | undefined, max: number): string | null {
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === "string" && text !== "" && text.length <= max ? text : null;
}

/**
 * The prefix keeps saved vouchers distinct from existing recurring links.
 */
function TemplatePicker({
  templates,
  saved,
  current,
  context,
}: {
  context: URLSearchParams;
  templates: readonly RecurringEntryTemplate[];
  saved: readonly { id: string; name: string }[];
  current: string | null;
}) {
  return (
    <Form action="/record" className="flex min-w-0 max-w-full items-center gap-2">
      {[...context].map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <label className="min-w-0">
        <span className="sr-only">テンプレートから</span>
        <AutoSubmitSelect
          name="template"
          defaultValue={current ?? ""}
          className="max-w-full sm:w-52"
        >
          <option value="">テンプレートから</option>
          {saved.length > 0 && (
            <optgroup label="取引テンプレート">
              {saved.map((item) => (
                <option key={item.id} value={`entry:${item.id}`}>
                  {item.name}
                </option>
              ))}
            </optgroup>
          )}
          {templates.length > 0 && (
            <optgroup label="定期取引">
              {templates.map((template) => (
                <option key={template.recurringItemId} value={template.recurringItemId}>
                  {template.name}
                </option>
              ))}
            </optgroup>
          )}
        </AutoSubmitSelect>
      </label>
      <Button type="submit" size="sm">
        開く
      </Button>
    </Form>
  );
}

type FlowTemplate = Extract<RecurringEntryTemplate, { type: "income" | "expense" }>;
type TransferTemplate = Extract<RecurringEntryTemplate, { type: "transfer" }>;

/** A 収入 / 支出 template as the form's first values (the date stays today). */
function simpleInitialOf(template: FlowTemplate): SimpleEntryInitial {
  return {
    counterpart: `wallet:${template.walletId}`,
    accountId: template.accountId,
    ...(template.taxCategoryCode
      ? { taxCategoryCode: template.taxCategoryCode, taxByDefault: true }
      : {}),
    ...(template.segmentId ? { segmentId: template.segmentId } : {}),
    ...(template.partnerId ? { partnerId: template.partnerId } : {}),
    amount: formatYenInput(template.amount),
    description: template.description,
  };
}

/** A 振替 template: 出金元 → 入金先, the amount and the name. */
function transferInitialOf(template: TransferTemplate): TransferInitial {
  return {
    fromWalletId: template.fromWalletId,
    toWalletId: template.toWalletId,
    amount: formatYenInput(template.amount),
    description: template.description,
  };
}

/** 取引の登録 (11 §4): 収入 / 支出 / 振替 / 伝票, 支出 by default. */
export default async function NewEntryPage({ searchParams }: PageProps<"/entries/new">) {
  const {
    type,
    date,
    amount,
    partner,
    partnerName: partnerNameParam,
    description: descriptionParam,
    tax: taxParam,
    registered: registeredParam,
    counterpart: counterpartParam,
    document: documentParam,
    payment,
    wait: waitParam,
    returnNext: returnNextParam,
    template: templateParam,
    copy: copyParam,
    actionReturn: actionReturnParam,
    from,
    timing,
    queue: queueParam,
  } = await searchParams;
  const origin = actionReturn(actionReturnParam);
  const back =
    origin?.back ??
    (from === "expenses"
      ? { href: "/expenses", label: "経費・支払" }
      : from === "sales"
        ? { href: "/sales", label: "売上・請求" }
        : from === "home"
          ? { href: "/", label: "ホーム" }
          : { href: BOOKS.href, label: BOOKS.label });
  const recordContext = new URLSearchParams();
  if (origin) recordContext.set("actionReturn", origin.back.href);
  if (from === "expenses" || from === "sales" || from === "home") recordContext.set("from", from);
  const prisma = await db();
  // 続けて記録: `?queue=` without a document opens the next one that is not recorded yet.
  const queueValue = Array.isArray(queueParam) ? queueParam[0] : queueParam;
  const queueExit = origin?.completed ?? "/actions";
  if (queueValue !== undefined && documentParam === undefined) {
    const [next, ...rest] = await listRecordableEvidenceIds(prisma, parseRecordQueue(queueValue));
    redirect(next ? recordDocumentHref(next, rest, recordContext.toString()) : queueExit);
  }
  if (copyParam !== undefined) {
    const id = queryText(copyParam, 64);
    if (!id) notFound();
    const source = await getJournalEntryDetail(prisma, id, await payrollVisibility());
    if (
      !source ||
      !canCopyEntry(source.kind) ||
      isInventoryEntry(source) ||
      isMonthlyAdjustmentEntry(source)
    )
      notFound();
    const today = todayInJapan();
    const preview = await previewVoucherCopyTax(
      prisma,
      {
        ...source,
        accountingMethod: source.fiscalYear.accountingMethod,
        lines: source.lines.map((line) => ({
          ...line,
          memoTagIds: line.memoTags.map((tag) => tag.id),
        })),
      },
      today,
    );
    const { initial, original, includeIds } = voucherDraft(
      source,
      source.kind,
      today,
      preview.lines,
    );
    const options = await loadEntryFormOptions(prisma, { includeIds });
    return (
      <>
        <PageHeader
          title="コピーして記録"
          back={{ href: `/entries/${source.id}`, label: "コピー元の取引" }}
        />
        <VoucherForm
          deal={await documentDeal(prisma, {})}
          key={source.id}
          options={options}
          today={today}
          initial={initial}
          kinds={[...new Set([...VOUCHER_KINDS, source.kind])]}
          mode={{
            kind: "new",
            copy: { original, entryId: source.id, previewDate: today, review: preview.review },
          }}
        />
      </>
    );
  }
  const [templates, template, saved] = await Promise.all([
    loadTemplates(),
    recordTemplate(templateParam),
    loadSaved(),
  ]);
  const selectedId = queryText(templateParam, 80);
  const savedTemplate = saved.find((item) => `entry:${item.id}` === selectedId);
  if (selectedId?.startsWith("entry:") && !savedTemplate?.body) notFound();
  const entryType = savedTemplate ? "voucher" : (template?.type ?? recordType(type));
  const [expenseOptions, assetLimits] =
    entryType === "expense"
      ? await Promise.all([loadExpenseFormOptions(prisma), loadExpenseAssetLimits(prisma)])
      : ([null, []] as const);
  const options = expenseOptions?.entry ?? (await loadEntryFormOptions(prisma));
  const candidates = await loadEntryCandidates(prisma);
  const today = todayInJapan();
  const entryDate = queryText(date, 10);
  // `?date=` (from a document or a 予定日) comes first; the forms default to `defaultEntryDate`.
  const dateParam = entryDate && isCalendarDate(entryDate) ? entryDate : undefined;
  const transferInitial: TransferInitial = {
    ...(template?.type === "transfer" ? transferInitialOf(template) : {}),
    ...(dateParam ? { entryDate: dateParam } : {}),
  };
  // 「この証憑から取引を登録」 (13 §4): the document's items start the 収入 / 支出 form, and the
  // document is linked once the entry is registered. Malformed values are left out.
  const initial: SimpleEntryInitial =
    template && template.type !== "transfer" ? simpleInitialOf(template) : {};
  if (dateParam) initial.entryDate = dateParam;
  const yen = parseYenInput(queryText(amount, 32) ?? "");
  if (yen !== null && yen >= 1n) initial.amount = formatYenInput(yen);
  const partnerId = queryText(partner, 64);
  if (partnerId && options.partners.some((item) => item.id === partnerId)) {
    initial.partnerId = partnerId;
  }
  const partnerName = queryText(partnerNameParam, 200);
  if (partnerName) initial.partnerNameCandidate = partnerName;
  const description = queryText(descriptionParam, 1_000);
  if (description) {
    initial.description = description.slice(0, 200);
    initial.descriptionTruncated = description.length > 200;
  }
  const taxCategoryCode = queryText(taxParam, 64);
  const suggestedTaxCategory = options.taxCategories.find(
    (category) =>
      category.code === taxCategoryCode &&
      (category.direction === "purchase" || category.direction === "none"),
  );
  if (suggestedTaxCategory) {
    initial.taxCategoryCode = suggestedTaxCategory.code;
    initial.taxByDefault = false;
  }
  const registered = queryText(registeredParam, 1);
  if (registered === "1") initial.registrationNumberPresent = true;
  if (registered === "0") initial.registrationNumberPresent = false;
  const counterpart = queryText(counterpartParam, 64);
  if (counterpart?.startsWith("wallet:")) {
    const walletId = counterpart.slice("wallet:".length);
    if (options.wallets.some((wallet) => wallet.id === walletId && wallet.isActive)) {
      initial.counterpart = counterpart;
    }
  }
  const documentId = queryText(documentParam, 64);
  const waitId = queryText(waitParam, 64);
  const waitDraft =
    entryType === "expense" && waitId ? await getExpenseWaitDraft(prisma, waitId) : null;
  if (waitParam !== undefined && !waitDraft) redirect("/actions?category=waiting");
  const returnNextCandidate = queryText(returnNextParam, 96);
  const returnNext =
    returnNextCandidate && /^wait:[a-zA-Z0-9_-]{1,64}$/u.test(returnNextCandidate)
      ? returnNextCandidate
      : undefined;
  if (waitDraft) {
    initial.entryDate = waitDraft.form.entryDate;
    initial.amount = formatYenInput(BigInt(waitDraft.form.amount));
    initial.description = waitDraft.form.description;
    initial.counterpart = `wallet:${waitDraft.walletId}`;
    initial.accountId = waitDraft.form.accountId;
    initial.taxCategoryCode = waitDraft.form.taxCategoryCode;
    initial.taxByDefault = false;
    initial.segmentId = waitDraft.form.segmentId;
    initial.partnerId = waitDraft.form.partnerId;
    initial.partnerNameCandidate = waitDraft.partnerName ?? undefined;
    initial.memoTagIds = waitDraft.form.memoTagIds;
    initial.detailLines = waitDraft.form.detailLines;
    initial.schedule = waitDraft.form.schedule;
    initial.documentId = waitDraft.documentId ?? undefined;
    initial.documentName = waitDraft.documentName ?? undefined;
  }
  const simple = entryType === "income" || entryType === "expense";
  const sourceId = waitDraft?.documentId ?? documentId;
  if (sourceId && entryType === "expense") {
    const evidence = await prisma.document.findUnique({
      where: { id: sourceId },
      select: {
        evidenceDisposition: true,
        expenseDecision: true,
        relatedEvidenceId: true,
        emailAttachments: {
          where: UNCLASSIFIED_ATTACHMENT_WHERE,
          select: { emailId: true },
          take: 1,
        },
      },
    });
    if (evidence?.emailAttachments[0])
      redirect(`/books/evidence/${evidence.emailAttachments[0].emailId}`);
    if (evidence && expenseEvidenceProblem(evidence)) redirect(`/books/evidence/${sourceId}`);
  }
  // Before the values: a reading that ends in between is then waited for, not missed (20 §10.5).
  const readingPending = sourceId && simple ? await isReadingPending(prisma, sourceId) : false;
  const source = sourceId && simple ? await getDocumentDetail(prisma, sourceId) : null;
  const sourceProposal = source ? await buildReadingProposal(prisma, source.id) : null;
  const card = source
    ? (await loadCardReceiptDefaults(prisma, [source.id])).get(source.id)
    : undefined;
  const sourceDraft = source ? expenseEvidenceDetails(source, sourceProposal, card) : null;
  const queue =
    queueValue !== undefined && entryType === "expense" && !waitDraft && documentId
      ? await listRecordableEvidenceIds(prisma, parseRecordQueue(queueValue, documentId))
      : null;
  const nextHref = queue ? nextRecordHref(queue, recordContext.toString()) : null;
  const linkDocument =
    source && source.status !== "voided"
      ? { id: source.id, name: source.originalName ?? DOCUMENT_KIND_LABELS[source.kind] }
      : undefined;
  if (source && linkDocument) {
    const draft = sourceDraft!;
    initial.documentId = source.id;
    initial.documentName = linkDocument.name;
    if (!initial.entryDate && draft.date) initial.entryDate = draft.date;
    if (!initial.amount && draft.amount) {
      initial.amount = formatYenInput(draft.amount);
    }
    if (
      !initial.partnerId &&
      source.partnerId &&
      options.partners.some((row) => row.id === source.partnerId)
    ) {
      initial.partnerId = source.partnerId;
    }
    if (!initial.partnerId && draft.partner.kind === "registered") {
      initial.partnerId = draft.partner.id;
    }
    if (!initial.partnerNameCandidate && draft.partner.kind === "candidate") {
      initial.partnerNameCandidate = draft.partner.name;
    }
    if (!initial.description && draft.note) {
      initial.description = draft.note.slice(0, 200);
      initial.descriptionTruncated = draft.note.length > 200;
    }
    if (
      initial.registrationNumberPresent === undefined &&
      draft.registrationNumberPresent !== null
    ) {
      initial.registrationNumberPresent = draft.registrationNumberPresent;
    }
    if (!initial.taxCategoryCode && draft.taxCategoryCode)
      initial.taxCategoryCode = draft.taxCategoryCode;
    initial.evidenceFoodRate = evidenceFoodRate(draft.taxCategoryCode);
    if (card && !waitDraft) initial.accountId = card.accountId ?? "";
    else if (draft.suggestedAccountId) initial.suggestedAccountId = draft.suggestedAccountId;
  }
  const sourceEvidence =
    source && linkDocument && sourceDraft
      ? {
          id: source.id,
          title: linkDocument.name,
          mime: source.mime,
          byteSize: source.byteSize,
          txnDate: sourceDraft.date ?? null,
          amount: sourceDraft.amount?.toString() ?? null,
          partnerId: sourceDraft.partner.kind === "registered" ? sourceDraft.partner.id : null,
          partnerName: sourceDraft.partner.kind === "none" ? null : sourceDraft.partner.name,
          description: sourceDraft.note ?? null,
          registrationNumberPresent: sourceDraft.registrationNumberPresent,
          taxCategoryCode: sourceDraft.taxCategoryCode ?? null,
          readingIssues: sourceProposal?.issues.map((issue) => issue.message) ?? [],
          foreignAmount: card ? null : (sourceProposal?.foreignAmount ?? null),
          suggestedAccountId: card ? null : (sourceDraft.suggestedAccountId ?? null),
          staged: source.staged,
          readingPending: !card && readingPending,
          cardReceipt: !!card,
          cardWalletId: card?.walletId,
        }
      : undefined;
  // From a document, the way the person paid the last one is chosen (05 §5).
  const lastPayment =
    entryType === "expense" &&
    documentId &&
    payment === undefined &&
    waitParam === undefined &&
    templateParam === undefined &&
    counterpartParam === undefined
      ? await loadLastEvidencePayment(prisma, await actor())
      : null;
  const user = expenseOptions ? await currentUser() : null;
  const defaultClaimantId = expenseOptions
    ? (expenseOptions.claimants.find((claimant) => claimant.email === user?.email)?.id ??
      expenseOptions.claimants[0]?.id ??
      "")
    : "";
  return (
    <>
      <PageHeader
        title={RECORD_TYPES[entryType].title}
        back={waitDraft && !origin ? { href: "/actions?category=waiting", label: "待機中" } : back}
      />
      {waitDraft ? null : (
        <EntryTypeSwitch
          current={entryType}
          context={recordContext.toString()}
          aside={
            templates.length > 0 || saved.length > 0 ? (
              <TemplatePicker
                templates={templates}
                saved={saved}
                current={savedTemplate ? selectedId : (template?.recurringItemId ?? null)}
                context={recordContext}
              />
            ) : undefined
          }
        />
      )}
      {queue ? (
        <div className="mb-3 flex items-center justify-between gap-3 lg:justify-start">
          <p className="text-sm font-bold">残り {queue.length + 1} 枚</p>
          <ButtonLink href={nextHref ?? queueExit} className="min-h-11">
            あとで
          </ButtonLink>
        </div>
      ) : null}
      {entryType === "voucher" ? (
        <VoucherForm
          deal={await documentDeal(prisma, {})}
          key={savedTemplate ? selectedId : (dateParam ?? "voucher")}
          {...(savedTemplate?.body
            ? {
                initial: templateVoucherDraft(savedTemplate.body, options, today),
                template: { id: savedTemplate.id, body: savedTemplate.body },
                focusAmount: true,
              }
            : {})}
          options={options}
          candidates={candidates}
          today={today}
          {...(dateParam ? { entryDate: dateParam } : {})}
          kinds={VOUCHER_KINDS}
          mode={{ kind: "new" }}
        />
      ) : entryType === "transfer" ? (
        <TransferForm
          key={[template?.recurringItemId ?? "transfer", dateParam].join("|")}
          options={options}
          today={today}
          initial={transferInitial}
        />
      ) : entryType === "expense" && expenseOptions ? (
        <ExpenseRecordFlow
          deal={await documentDeal(prisma, {})}
          key={waitDraft?.id ?? initial.documentId ?? "new-expense"}
          options={expenseOptions}
          assetLimits={assetLimits}
          candidates={candidates}
          today={today}
          initial={initial}
          sourceEvidence={sourceEvidence}
          defaultClaimantId={defaultClaimantId}
          waitDraft={waitDraft}
          returnNext={returnNext}
          completedHref={origin?.completed}
          nextHref={nextHref ?? undefined}
          discardedHref={nextHref ?? queueExit}
          initialPayment={
            payment === "company" || payment === "cash" || payment === "owner"
              ? payment
              : card
                ? "company"
                : (lastPayment?.kind ?? null)
          }
          initialCompanyWalletId={
            card
              ? (card.walletId ?? "")
              : lastPayment?.kind === "company"
                ? lastPayment.walletId
                : undefined
          }
        />
      ) : (
        <SimpleEntryForm
          deal={await documentDeal(prisma, {})}
          key={[
            entryType,
            template?.recurringItemId,
            linkDocument?.id,
            initial.entryDate,
            initial.amount,
            initial.partnerId,
            initial.partnerNameCandidate,
            initial.description,
            initial.taxCategoryCode,
            initial.registrationNumberPresent,
            initial.descriptionTruncated,
            initial.counterpart,
          ].join("|")}
          type={entryType}
          options={options}
          candidates={candidates}
          today={today}
          initial={initial}
          linkDocument={linkDocument}
          completedHref={origin?.completed}
          initialTiming={timing === "later" ? "later" : "settled"}
        />
      )}
    </>
  );
}
