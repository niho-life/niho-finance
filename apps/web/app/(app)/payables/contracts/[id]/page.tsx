import {
  getServiceContract,
  SERVICE_EXEMPTIONS,
  SERVICE_NOTICE_METHODS,
  todayInJapan,
} from "@niho-finance/db";
import {
  calculateFeeWithholding,
  FEE_WITHHOLDING_KINDS,
  serviceWithholdingKind,
  SERVICE_FEE_KINDS,
} from "@niho-finance/ledger";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { contractEvidence } from "../evidence";
import {
  Choice,
  ContractConditions,
  ContractForm,
  TextField,
  compensationLabels,
  feeLabels,
  type Option,
} from "../form";

export const metadata = { title: "業務委託の契約詳細" };
const choices = (labels: readonly string[]) => labels.map((label) => ({ id: label, label }));
const yen = (amount: bigint) => `${formatAmountDisplay(amount)}円`;
type Contract = NonNullable<Awaited<ReturnType<typeof getServiceContract>>>;

function NoticeFields({ today, documents }: { today: string; documents: Option[] }) {
  return (
    <>
      <TextField
        name="recordedOn"
        label="通知した日"
        type="date"
        defaultValue={today}
        max={today}
        required
      />
      <Choice name="method" label="方法" options={choices(SERVICE_NOTICE_METHODS)} required />
      <Choice
        name="documentId"
        label="通知の証憑"
        options={documents}
        placeholder="選んでください"
        required
      />
    </>
  );
}

function Renewal({ row, today, documents }: { row: Contract; today: string; documents: Option[] }) {
  const decision =
    row.renewal === "renew" ? "更新する" : row.renewal === "end" ? "更新しない" : "未定";
  return (
    <section id="renewal" className="grid gap-3 border-y border-border py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-bold">更新 · {decision}</h2>
        <p className="text-sm text-muted">
          {row.noticeDates && row.renewal !== "renew"
            ? `${formatDate(row.renewal === "end" ? row.noticeDates.noticeBy : row.noticeDates.decideOn)} までに${row.renewal === "end" ? "予告" : "更新を決める"} · `
            : ""}
          満了・解除 {formatDate(row.effectiveEnd)}
        </p>
      </div>
      {row.cancelledAt ? null : (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">更新を決める</summary>
          <div className="mt-3">
            <ContractForm id={row.id} operation="renewal" label="更新の方針を保存">
              <fieldset className="flex flex-wrap gap-4 text-sm">
                <legend className="sr-only">更新の方針</legend>
                {[
                  ["undecided", "未定"],
                  ["renew", "更新する"],
                  ["end", "更新しない"],
                ].map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="renewal"
                      value={value}
                      defaultChecked={row.renewal === value}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <TextField
                name="terminationOn"
                label="中途解除する日（任意）"
                type="date"
                min={row.startsOn}
                max={row.endsOn}
                defaultValue={row.terminationOn ?? ""}
              />
            </ContractForm>
          </div>
        </details>
      )}
      {row.renewal === "renew" && !row.cancelledAt ? (
        <div>
          <ButtonLink
            href={`/payables/contracts/new?renew=${row.id}`}
            variant="secondary"
            size="sm"
          >
            更新先の契約を登録
          </ButtonLink>
        </div>
      ) : null}
      {row.renewal === "end" && row.subject && !row.cancelledAt ? (
        <>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">予告を記録</summary>
            <div className="mt-3">
              <ContractForm id={row.id} operation="notice" label="予告を記録">
                <NoticeFields today={today} documents={documents} />
              </ContractForm>
            </div>
          </details>
          <details>
            <summary className="cursor-pointer text-sm text-muted">予告が要らない場合</summary>
            <div className="mt-3">
              <ContractForm id={row.id} operation="exempt" label="例外の理由を記録">
                <input type="hidden" name="recordedOn" value={today} />
                <Choice name="method" label="事由" options={choices(SERVICE_EXEMPTIONS)} required />
                <TextField name="reason" label="理由" maxLength={500} required />
                <Choice
                  name="documentId"
                  label="証憑（任意）"
                  options={documents}
                  placeholder="選んでください"
                />
              </ContractForm>
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}

function Details({ row, today, documents }: { row: Contract; today: string; documents: Option[] }) {
  const fee = feeLabels[row.feeKind as keyof typeof feeLabels] ?? feeLabels.unknown;
  const subject = row.partner.isSpecifiedContractor;
  return (
    <section id="conditions" className="grid gap-3 py-5">
      <h2 className="font-bold">契約の条件</h2>
      <dl className="grid gap-x-5 gap-y-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted">期間</dt>
          <dd>
            {formatDate(row.startsOn)} 〜 {formatDate(row.endsOn)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">報酬</dt>
          <dd>
            {compensationLabels[row.compensationKind as keyof typeof compensationLabels]}{" "}
            {yen(row.rate)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">支払条件</dt>
          <dd>
            {row.closingDay === 31 ? "月末" : `${row.closingDay}日`}締め・
            {row.dueMonths ? `${row.dueMonths}か月後` : "当月"}の
            {row.dueDay === 31 ? "月末" : `${row.dueDay}日`}
          </dd>
        </div>
        <div>
          <dt className="text-muted">フリーランス法の対象</dt>
          <dd>{subject === null ? "未確認" : row.subject ? "対象" : "対象外"}</dd>
        </div>
        <div>
          <dt className="text-muted">契約書</dt>
          <dd className="break-words">
            <Link className="underline" href={`/documents/${row.contractDocument.id}`}>
              {row.contractDocument.originalName ?? "証憑を開く"}
            </Link>
          </dd>
        </div>
      </dl>
      {row.subject && row.missingConditions.length > 0 ? (
        <p className="text-sm text-muted">
          明示する条件の確認 · {row.missingConditions.join("、")}
        </p>
      ) : null}
      {row.missingDisclosure ? <p className="text-sm">条件の明示が未記録</p> : null}
      {row.cancelledAt ? null : (
        <>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">
              フリーランス法の対象を確かめる
            </summary>
            <div className="mt-3">
              <ContractForm
                id={row.partner.mergedIntoId ?? row.partnerId}
                operation="subject"
                label="対象の確認を保存"
              >
                <p className="text-sm text-muted">
                  従業員を使わない個人、または代表者以外の役員がいなく、従業員を使わない法人が対象です。
                </p>
                <Choice
                  name="subject"
                  label="フリーランス法の対象"
                  defaultValue={subject === null ? "" : subject ? "yes" : "no"}
                  placeholder="未確認"
                  options={[
                    { id: "yes", label: "対象" },
                    { id: "no", label: "対象外" },
                  ]}
                />
              </ContractForm>
            </div>
          </details>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">契約を直す</summary>
            <div className="mt-3">
              <ContractForm id={row.id} operation="conditions" label="条件を保存">
                <TextField
                  name="work"
                  label="業務の内容"
                  defaultValue={row.work}
                  maxLength={2000}
                  required
                />
                <TextField
                  name="rate"
                  label="報酬（円）"
                  defaultValue={String(row.rate)}
                  inputMode="numeric"
                  required
                />
                <ContractConditions values={{ ...row, rate: String(row.rate) }} />
              </ContractForm>
            </div>
          </details>
          {row.subject ? (
            <details>
              <summary className="cursor-pointer text-sm font-semibold">明示を記録</summary>
              <div className="mt-3">
                <ContractForm id={row.id} operation="disclosure" label="明示を記録">
                  <NoticeFields today={today} documents={documents} />
                </ContractForm>
              </div>
            </details>
          ) : null}
        </>
      )}
      {row.notices.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">明示・予告の履歴</summary>
          <ul className="mt-2 grid gap-1 text-sm">
            {row.notices.map(({ id, kind, recordedOn, method, reason, document }) => (
              <li key={id} className="break-words">
                {formatDate(recordedOn)} ·{" "}
                {kind === "notice" ? "予告" : kind === "disclosure" ? "明示" : "予告の例外"} ·{" "}
                {method}
                {reason ? ` · ${reason}` : ""}
                {document ? (
                  <Link href={`/documents/${document.id}`} className="ml-2 underline">
                    {document.originalName ?? "証憑"}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <details className="text-sm text-muted">
        <summary className="cursor-pointer font-semibold">経理の詳細</summary>
        <p className="mt-2">報酬の種類 · {fee}</p>
        <p>受領した日を計上日として記録し、その日に応じた仕入税額控除を適用します。</p>
        {!row.cancelledAt ? (
          <details className="mt-4">
            <summary className="cursor-pointer">契約を取り消す</summary>
            <div className="mt-3">
              <ContractForm id={row.id} operation="cancel" label="契約を取り消す">
                <TextField name="reason" label="取消理由" maxLength={500} required />
              </ContractForm>
            </div>
          </details>
        ) : null}
      </details>
    </section>
  );
}

function Payments({
  row,
  today,
  invoices,
  taxes,
}: {
  row: Contract;
  today: string;
  invoices: Option[];
  taxes: Option[];
}) {
  const payments = row.installments.filter((payment) => payment.active || row.cancelledAt);
  const fee = serviceWithholdingKind(
    row.partner.isIndividual,
    SERVICE_FEE_KINDS.find((kind) => kind === row.feeKind) ?? "unknown",
  );
  const entries = payments.map((payment) => {
    const gross = payment.actualAmount ?? payment.plannedAmount;
    const recorded = payment.payableDocument?.payableEntry?.payableWithholding;
    const kind = FEE_WITHHOLDING_KINDS.find((candidate) => candidate === (recorded?.kind ?? fee));
    const withholding =
      recorded?.overrideTax ??
      (kind ? calculateFeeWithholding(kind, recorded?.baseAmount ?? gross) : 0n);
    return { ...payment, gross, withholding };
  });
  const sum = entries.reduce(
    (total, entry) => ({ gross: total.gross + entry.gross, tax: total.tax + entry.withholding }),
    { gross: 0n, tax: 0n },
  );
  const awaiting = payments.filter((item) => !item.receivedOn);
  return (
    <section id="payments" className="grid gap-3 border-t border-border py-4">
      <h2 className="font-bold">支払予定</h2>
      {payments.length ? (
        <div role="table" aria-label="契約の支払予定" className="text-sm">
          <div role="row" className="sr-only">
            {["受領月", "支払期日", "報酬", "源泉徴収（見込）", "支払額", "状態"].map((title) => (
              <span key={title} role="columnheader">
                {title}
              </span>
            ))}
          </div>
          {entries.map((item) => (
            <div
              key={item.id}
              role="row"
              className="grid grid-cols-4 gap-x-2 gap-y-1 border-b border-border py-2 sm:grid-cols-6"
            >
              <span role="cell" className="col-span-2 sm:col-span-1">
                {item.plannedOn.slice(0, 7)}
              </span>
              <span role="cell" className="col-span-2 sm:col-span-1">
                {formatDate(item.dueOn)}
              </span>
              <span role="cell" className="num">
                報酬 {yen(item.gross)}
              </span>
              <span role="cell" className="num">
                源泉 {yen(item.withholding)}
              </span>
              <span role="cell" className="num">
                支払 {yen(item.gross - item.withholding)}
              </span>
              <span role="cell">
                {item.payableDocumentId ? (
                  <Link className="underline" href={`/payables/${item.payableDocumentId}`}>
                    {item.payableDocument?.payableEntry?.status === "voided"
                      ? "取消済み"
                      : "支払予定を開く"}
                  </Link>
                ) : (
                  "これから"
                )}
              </span>
            </div>
          ))}
          <div role="row" className="flex flex-wrap gap-x-3 py-2 font-bold">
            <span role="cell" aria-colspan={2}>
              合計
            </span>
            <span role="cell">報酬 {yen(sum.gross)}</span>
            <span role="cell">源泉 {yen(sum.tax)}</span>
            <span role="cell">支払 {yen(sum.gross - sum.tax)}</span>
            <span role="cell" />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted">受領を記録すると支払予定が作られます。</p>
      )}
      {row.cancelledAt || (row.compensationKind === "monthly" && awaiting.length === 0) ? null : (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">受領を記録</summary>
          <div className="mt-3">
            <ContractForm id={row.id} operation="receipt" label="受領を登録">
              {row.compensationKind === "monthly" ? (
                <Choice
                  name="installmentId"
                  label="対象の予定"
                  options={awaiting.map((payment) => ({
                    id: payment.id,
                    label: `${payment.plannedOn.slice(0, 7)} · ${yen(payment.plannedAmount)}`,
                  }))}
                  required
                />
              ) : null}
              <TextField
                name="receivedOn"
                label="実際の受領日"
                type="date"
                defaultValue={today}
                max={today}
                required
              />
              <Choice
                name="documentId"
                label="受領した請求書"
                options={invoices}
                placeholder="選んでください"
                required
              />
              {row.compensationKind === "hourly" ? (
                <TextField
                  name="minutes"
                  label="受領した作業時間（分）"
                  type="number"
                  min={1}
                  required
                />
              ) : null}
              <TextField
                name="actualAmount"
                label="報酬を変更する場合の額（円）"
                inputMode="numeric"
              />
              <TextField name="reductionReason" label="減額する場合の理由" maxLength={500} />
              <details>
                <summary className="cursor-pointer text-sm text-muted">経理の詳細</summary>
                <div className="mt-2 grid gap-3">
                  <Choice
                    name="taxCategoryCode"
                    label="税区分"
                    defaultValue={row.partner.defaultTaxCategoryCode ?? "purchase_10"}
                    options={taxes}
                    required
                  />
                  <TextField
                    name="baseAmount"
                    label="報酬と源泉徴収の対象額が異なる場合（円）"
                    inputMode="numeric"
                  />
                </div>
              </details>
            </ContractForm>
          </div>
        </details>
      )}
    </section>
  );
}

export default async function ContractPage({ params }: PageProps<"/payables/contracts/[id]">) {
  await authorize("accountant", { registerFirstOwner: false });
  const { id } = await params;
  const prisma = await db();
  const [row, documents, invoices, categories] = await Promise.all([
    getServiceContract(prisma, id),
    contractEvidence(prisma),
    contractEvidence(prisma, true),
    prisma.taxCategory.findMany({
      where: { isActive: true, direction: { in: ["purchase", "none"] } },
      select: { code: true, name: true },
      orderBy: { code: "asc" },
    }),
  ]);
  if (!row) notFound();
  const today = todayInJapan();
  return (
    <>
      <PageHeader
        title={row.partner.name}
        meta={row.cancelledAt ? "取消済み" : undefined}
        back={{ href: "/payables/contracts", label: "業務委託の契約" }}
      />
      <p className="mb-4 break-words text-sm">{row.work}</p>
      <Renewal row={row} today={today} documents={documents} />
      <Details row={row} today={today} documents={documents} />
      <Payments
        row={row}
        today={today}
        invoices={invoices}
        taxes={categories.map(({ code, name }) => ({ id: code, label: name }))}
      />
    </>
  );
}
