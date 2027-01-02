import { contractChoices, getContract, todayInJapan } from "@niho-finance/db";
import { CONTRACT_KIND_LABELS, CONTRACT_RENEWAL_LABELS } from "@niho-finance/db/contract-rules";
import { addDays, addMonthsClamped, isPreviewableMime } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { displayActor, formatDate, formatDateTime } from "@/lib/format";
import { ContractForm } from "../contract-form";
import { ContractActions } from "../review";
import { contractAmount, dayWithWeekday } from "../view";

export const metadata: Metadata = { title: "契約の詳細" };

export default async function ContractPage({ params, searchParams }: PageProps<"/contracts/[id]">) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const today = todayInJapan();
  const { id } = await params;
  const query = await searchParams;
  const contract = await getContract(prisma, id, user, today);
  if (!contract) notFound();
  const { can, documents, renewal, renewMonths, noticeValue, noticeUnit, endedOn } = contract;

  if (can.edit && query.edit === "yes") {
    return (
      <>
        <PageHeader title="契約の変更" back={{ href: `/contracts/${id}`, label: contract.title }} />
        <ContractForm
          key={contract.revision}
          {...await contractChoices(prisma)}
          today={today}
          contract={{
            id,
            revision: contract.revision,
            title: contract.title,
            partnerId: contract.partnerId,
            counterparty: contract.counterparty,
            kind: contract.kind,
            agreedOn: contract.agreedOn,
            startsOn: contract.startsOn,
            endsOn: contract.endsOn,
            renewal,
            renewMonths,
            noticeValue,
            noticeUnit,
            amount: contract.amount,
            amountUnit: contract.amountUnit,
            assigneeId: contract.assigneeId,
            originalPlace: contract.originalPlace,
            note: contract.note,
            confirmedThrough: contract.confirmedThrough,
            endedOn,
            files: documents.map((file) => ({ id: file.id, name: file.name })),
          }}
        />
      </>
    );
  }

  const fromActions = query.from === "actions";
  const notice =
    renewal === "auto" && noticeValue && noticeUnit
      ? `${noticeValue}${noticeUnit === "month" ? " か月前" : " 日前"}まで`
      : null;
  const rows: [string, string | null | undefined][] = [
    ["相手", contract.counterparty],
    [
      "期間",
      contract.startsOn || contract.periodEnd
        ? `${contract.startsOn ? formatDate(contract.startsOn) : ""} – ${contract.periodEnd ? formatDate(contract.periodEnd) : ""}`.trim()
        : null,
    ],
    [
      "更新",
      renewal === "auto" && renewMonths
        ? `${CONTRACT_RENEWAL_LABELS[renewal]} · ${renewMonths} か月ごと`
        : CONTRACT_RENEWAL_LABELS[renewal],
    ],
    ["解約の申し出", notice],
    [
      "金額",
      contract.amount === null ? null : contractAmount(contract.amount, contract.amountUnit),
    ],
    ["締結日", contract.agreedOn ? formatDate(contract.agreedOn) : null],
    ["担当", contract.assignee?.name],
    ["原本の場所", contract.originalPlace],
    ["メモ", contract.note],
  ];
  const fileHref = (documentId: string) => `/contracts/${id}/files/${documentId}`;
  const [first] = documents.filter(({ mime }) => isPreviewableMime(mime));
  const end = contract.periodEnd ?? today;
  const [heading, date] = endedOn
    ? [contract.state === "ended" ? "終わった日" : "終わる日", endedOn]
    : [
        renewal === "none"
          ? "契約の終わり"
          : notice && contract.deadline
            ? "解約の申し出の期限"
            : "期間の終わり",
        contract.deadline ?? contract.periodEnd,
      ];

  return (
    <>
      <PageHeader
        title={contract.title}
        meta={[CONTRACT_KIND_LABELS[contract.kind], contract.deletedAt ? "削除済み" : null]
          .filter(Boolean)
          .join(" · ")}
        back={
          fromActions
            ? { href: "/actions", label: "要対応" }
            : { href: "/contracts", label: "契約書" }
        }
        actions={
          <ContractActions
            key={contract.revision}
            id={id}
            revision={contract.revision}
            renewal={renewal}
            review={contract.state === "review"}
            ended={endedOn !== null}
            periodEnd={end}
            nextEnd={addDays(addMonthsClamped(addDays(end, 1), 12), -1)}
            can={can}
            {...(fromActions ? { done: "/actions" } : {})}
          />
        }
      />
      <div
        className={`grid gap-8 ${documents.length ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]" : "max-w-2xl"}`}
      >
        <div className="min-w-0">
          {date ? (
            <div className="mb-6">
              <p className="text-sm text-muted">{heading}</p>
              <p className="flex flex-wrap items-baseline gap-x-3">
                <strong
                  className={`num text-2xl ${contract.state === "review" && date < today ? "text-danger" : ""}`}
                >
                  {dayWithWeekday(date)}
                </strong>
                <span
                  className={`text-sm font-bold ${contract.state === "review" ? "text-warn" : "text-muted"}`}
                >
                  {contract.stateLabel}
                </span>
              </p>
            </div>
          ) : null}
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 text-sm">
            {rows
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div
                  key={label}
                  className="col-span-full grid grid-cols-subgrid border-b border-border py-2.5"
                >
                  <dt className="text-muted">{label}</dt>
                  <dd className="whitespace-pre-wrap break-words">{value}</dd>
                </div>
              ))}
          </dl>
          {contract.history.length ? (
            <details className="mt-5 text-sm">
              <summary className="cursor-pointer font-semibold max-md:min-h-11">履歴</summary>
              <ul className="mt-2 grid gap-2">
                {contract.history.map(({ action, at, by }, index) => (
                  <li key={index} className="break-words">
                    <span className="num text-muted">{formatDateTime(at)}</span> ·{" "}
                    {displayActor(by)} · {action}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
        {documents.length ? (
          <section aria-labelledby="files" className="min-w-0">
            <h2 id="files" className="mb-2 text-sm font-bold">
              ファイル
            </h2>
            <ul className="mb-3 text-sm">
              {documents.map(({ id: documentId, name }) => (
                <li key={documentId}>
                  <a
                    href={fileHref(documentId)}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex items-center break-all py-1 underline underline-offset-4 max-md:min-h-11"
                  >
                    {name}
                  </a>
                </li>
              ))}
            </ul>
            {first ? (
              <div className="overflow-hidden rounded-card border border-border bg-surface-2 max-md:hidden">
                {first.mime === "application/pdf" ? (
                  <iframe
                    src={`${fileHref(first.id)}#navpanes=0&view=FitH`}
                    title={first.name}
                    className="block h-[70vh] w-full bg-surface"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- evidence is served as stored, never re-encoded
                  <img
                    src={fileHref(first.id)}
                    alt={first.name}
                    className="mx-auto block max-h-[70vh] max-w-full object-contain"
                  />
                )}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
