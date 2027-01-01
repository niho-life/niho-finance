import { actionReturn, withActionReturn } from "@/lib/action-center-view";
import {
  loadPayableFormOptions,
  todayInJapan,
  type PayableFormDocument,
  type PayableFormOptions,
} from "@niho-finance/db";
import { DOCUMENT_KIND_LABELS, formatYenInput, isPreviewableMime } from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { InfoButton } from "@/components/ui/info-button";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDate, formatYenDisplay, walletLabel } from "@/lib/format";
import { PayableUploader } from "./payable-uploader";
import { PayableForm, type PayableFormModel } from "../_components/payable-form";

export const metadata: Metadata = { title: "支払予定を登録" };

function param(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first && first.length <= 64 ? first : null;
}

/** The chosen document (25 §7.1): its file, the search items and 「証憑を開く」. */
function ChosenDocument({
  document,
  backHref,
}: {
  document: PayableFormDocument;
  backHref?: string;
}) {
  return (
    <section
      aria-label="選んだ証憑"
      className="min-w-0 self-start overflow-hidden rounded-card border border-border bg-surface"
    >
      {document.mime === "application/pdf" ? (
        <iframe
          className="block h-64 w-full border-b border-border bg-surface-2 md:h-[60vh]"
          src={`/api/documents/${document.id}/file#toolbar=0&navpanes=0`}
          title="請求書のプレビュー"
        />
      ) : isPreviewableMime(document.mime) ? (
        // eslint-disable-next-line @next/next/no-img-element -- show the authorized evidence in its original form
        <img
          className="mx-auto block max-h-[60vh] max-w-full object-contain"
          src={`/api/documents/${document.id}/file`}
          alt="請求書のプレビュー"
        />
      ) : null}
      <div className="grid min-w-0 gap-2 px-4 py-3">
        <div className="min-w-0">
          <p className="font-bold break-words">{document.originalName ?? "ファイル名なし"}</p>
          <p className="num text-[13px] text-muted">
            {[
              DOCUMENT_KIND_LABELS[document.kind],
              document.txnDate ? formatDate(document.txnDate) : "取引年月日なし",
              document.amount === null ? "金額なし" : `${formatYenDisplay(document.amount)} 円`,
              document.partnerName ?? "取引先なし",
            ].join(" · ")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <a
            href={`/api/documents/${document.id}/file`}
            target="_blank"
            rel="noopener"
            className="font-bold underline underline-offset-4"
          >
            証憑を開く
          </a>
          <Link
            href={withActionReturn("/payables/new", backHref)}
            className="text-muted underline underline-offset-4"
          >
            別の証憑を選ぶ
          </Link>
        </div>
      </div>
    </section>
  );
}

/** 候補 (25 §7.1): 要対応の証憑か受領した請求書で、支払の登録がないもの, newest first. */
function Candidates({
  options,
  backHref,
  books,
}: {
  options: PayableFormOptions;
  backHref?: string;
  books: boolean;
}) {
  if (options.candidates.length === 0) {
    return (
      <EmptyState
        title="登録できる証憑がありません"
        action={
          books ? (
            <ButtonLink href="/documents" size="sm">
              証憑を開く
            </ButtonLink>
          ) : (
            <PayableUploader />
          )
        }
      />
    );
  }
  return (
    <section aria-labelledby="payable-candidates">
      <h2 id="payable-candidates" className="mb-1 text-[15px] font-extrabold">
        受領した請求書を選ぶ{" "}
        <InfoButton label="受領した請求書の候補">
          未登録の証憑を新しい順に表示します。候補がなければ証憑を預けてください。
        </InfoButton>
      </h2>
      <ul className="overflow-hidden rounded-card border border-border bg-surface">
        {options.candidates.map((candidate) => (
          <li key={candidate.id} className="border-b border-border last:border-b-0">
            <Link
              href={withActionReturn(`/payables/new?document=${candidate.id}`, backHref)}
              className="flex min-h-12 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3.5 py-2.5 hover:bg-black/[0.02]"
            >
              <span className="min-w-0 flex-1 font-bold break-words">
                {candidate.originalName ?? "ファイル名なし"}
              </span>
              <span className="num text-[13px] text-muted">
                {[
                  candidate.txnDate ? formatDate(candidate.txnDate) : null,
                  candidate.partnerName,
                  candidate.amount === null ? null : `${formatYenDisplay(candidate.amount)} 円`,
                ]
                  .filter(Boolean)
                  .join(" · ") || DOCUMENT_KIND_LABELS[candidate.kind]}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * 未払として登録 (25 §7.1): `?document=` the received invoice to register (from the document's
 * detail), else the candidates to choose from. The form is filled from the document's search items
 * and the partner's defaults.
 */
export default async function NewPayablePage({ searchParams }: PageProps<"/payables/new">) {
  const query = await searchParams;
  const origin = actionReturn(query.actionReturn);
  const documentId = param(query.document);
  const prisma = await db();
  const { books, segments } = await loadCompanyFeatures();
  const options = await loadPayableFormOptions(prisma, { documentId });
  if (documentId && !options.document) notFound();
  const { document, values } = options;

  let body;
  if (!document) {
    body = (
      <>
        <Candidates options={options} backHref={origin?.back.href} books={books} />
        {!books && options.candidates.length > 0 ? <PayableUploader /> : null}
      </>
    );
  } else if (document.problem || !values) {
    body = (
      <>
        <ChosenDocument document={document} backHref={origin?.back.href} />
        <p className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-warn-soft px-3.5 py-2.5 text-[14px] text-warn">
          {document.problem}
          {document.registered ? (
            <ButtonLink
              href={withActionReturn(`/payables/${document.id}`, origin?.back.href)}
              size="sm"
            >
              支払を開く
            </ButtonLink>
          ) : null}
        </p>
      </>
    );
  } else {
    const model: PayableFormModel = {
      documentId: document.id,
      documentRegistrationNumber: document.invoiceRegistrationNumber,
      rates: document.rates,
      evidenceRate: document.evidenceRate,
      documentNumber: document.evidenceNumber,
      feeSpecialDueHeadcount: options.feeSpecialDueHeadcount,
      feeSpecialDueApproved: options.feeSpecialDueApproved,
      partners: options.partners,
      accounts: options.accounts,
      taxCategories: options.taxCategories,
      segments: segments ? options.segments : [],
      wallets: options.wallets.map((wallet) => ({ id: wallet.id, label: walletLabel(wallet) })),
      fiscalYears: options.fiscalYears,
      taxRules: options.taxRules,
      defaults: options.defaults,
      initial: {
        partnerId: values.partnerId ?? "",
        invoiceDate: values.invoiceDate ?? todayInJapan(),
        evidenceDueDate: document.evidenceDueDate,
        amount: formatYenInput(values.amount),
        walletId: values.walletId ?? "",
      },
    };
    body = (
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <ChosenDocument document={document} backHref={origin?.back.href} />
        <PayableForm key={document.id} model={model} completedHref={origin?.completed} />
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="支払予定を登録"
        back={origin?.back ?? { href: "/expenses?queue=due", label: "経費・支払" }}
      />
      {body}
    </>
  );
}
