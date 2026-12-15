import {
  getServiceContract,
  getPayableDetail,
  SERVICE_EXEMPTIONS,
  SERVICE_NOTICE_METHODS,
  todayInJapan,
} from "@niho-finance/db";
import {
  calculateFeeWithholding,
  describePaymentTerms,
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
  ContractEditSheet,
  ContractRenewalPicker,
  ContractForm,
  TextField,
  type Option,
} from "../form";
import { compensationLabels, feeLabels } from "../labels";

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
  return (
    <section id="renewal" className="grid gap-3 border-y border-border py-4">
      {row.noticeDates && row.renewal !== "renew" ? (
        <p className="text-sm">
          {row.renewal === "undecided" ? (
            <>
              <b>更新するかを決める · {formatDate(row.noticeDates.decideOn)} まで</b>{" "}
            </>
          ) : null}
          <span className="text-muted">
            更新しないときは {formatDate(row.noticeDates.noticeBy)} までに予告します。
          </span>
        </p>
      ) : null}
      {row.cancelledAt ? null : <ContractRenewalPicker id={row.id} value={row.renewal} />}
      {row.renewal === "end" && !row.cancelledAt ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">中途解除日を設定</summary>
          <div className="mt-3">
            <ContractForm id={row.id} operation="renewal" label="中途解除日を保存">
              <input type="hidden" name="renewal" value="end" />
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
      ) : null}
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
  const disclosure = row.notices.find((notice) => notice.kind === "disclosure");
  const conditions = [
    [
      "相手",
      <Link
        key="partner"
        className="underline-offset-4 hover:underline"
        href={`/settings/partners/${row.partner.mergedIntoId ?? row.partnerId}`}
      >
        {row.partner.name}
        {row.partner.isIndividual === null
          ? ""
          : row.partner.isIndividual
            ? "（個人）"
            : "（法人）"}
        {row.partner.invoiceRegistrationNumber ? " · 登録番号あり" : " · 登録番号なし"}
        {row.subject ? " · フリーランス法の対象" : ""}
      </Link>,
    ],
    ["業務の内容", row.work],
    ["期間", `${formatDate(row.startsOn)} – ${formatDate(row.effectiveEnd)}`],
    [
      "報酬",
      `${compensationLabels[row.compensationKind as keyof typeof compensationLabels]} ${yen(row.rate)} · ${fee}`,
    ],
    ["支払期日", describePaymentTerms(row)],
    [
      "取引条件の明示",
      disclosure ? (
        <span key="disclosure">
          {formatDate(disclosure.recordedOn)} · {disclosure.method}
          {disclosure.document ? (
            <>
              {" "}
              ·{" "}
              <Link className="underline" href={`/documents/${disclosure.document.id}`}>
                {disclosure.document.originalName ?? "証憑"}
              </Link>
            </>
          ) : null}
        </span>
      ) : row.subject ? (
        "未記録"
      ) : (
        "—"
      ),
    ],
  ] as const;
  return (
    <section id="conditions" className="grid gap-3 py-5">
      <h2 className="font-bold">条件</h2>
      <dl className="divide-y divide-border rounded-card border border-border text-sm">
        {conditions.map(([label, value]) => (
          <div key={label} className="grid gap-1 px-3 py-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <dt className="font-semibold text-muted">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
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
    </section>
  );
}

function Payments({
  paymentStates,
  row,
  today,
  invoices,
  taxes,
}: {
  row: Contract;
  today: string;
  invoices: Option[];
  taxes: Option[];
  paymentStates: ReadonlyMap<string, string>;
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
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[39rem] text-sm" aria-label="契約の支払予定">
            <thead className="border-b border-border text-xs text-muted">
              <tr>
                <th scope="col" className="p-2 text-left">
                  対象
                </th>
                <th scope="col" className="p-2 text-right">
                  報酬（円）
                </th>
                <th scope="col" className="p-2 text-right">
                  源泉所得税（円）
                </th>
                <th scope="col" className="p-2 text-right">
                  支払額（円）
                </th>
                <th scope="col" className="p-2 text-left">
                  支払期日
                </th>
                <th scope="col" className="p-2 text-left">
                  状態
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries.map((item) => (
                <tr key={item.id}>
                  <th scope="row" className="num p-2 text-left font-medium">
                    {item.plannedOn.slice(0, 7).replace("-", "/")} 分
                  </th>
                  <td className="num p-2 text-right">{formatAmountDisplay(item.gross)}</td>
                  <td className="num p-2 text-right">{formatAmountDisplay(item.withholding)}</td>
                  <td className="num p-2 text-right">
                    {formatAmountDisplay(item.gross - item.withholding)}
                  </td>
                  <td className="num p-2">{formatDate(item.dueOn)}</td>
                  <td className="p-2">
                    {item.payableDocumentId ? (
                      <Link className="underline" href={`/payables/${item.payableDocumentId}`}>
                        {paymentStates.get(item.payableDocumentId) ?? "支払予定"}
                      </Link>
                    ) : (
                      <span className="text-muted">これから</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-border font-bold">
              <tr>
                <th scope="row" className="p-2 text-left">
                  計 {entries.length} 件
                </th>
                <td className="num p-2 text-right">{formatAmountDisplay(sum.gross)}</td>
                <td className="num p-2 text-right">{formatAmountDisplay(sum.tax)}</td>
                <td className="num p-2 text-right">{formatAmountDisplay(sum.gross - sum.tax)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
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
  const paymentStates = new Map(
    await Promise.all(
      row.installments.flatMap(({ payableDocumentId }) =>
        payableDocumentId
          ? [
              getPayableDetail(prisma, payableDocumentId, { today }).then(
                (payment) =>
                  [
                    payableDocumentId,
                    payment?.state === "paid"
                      ? "支払済み"
                      : payment?.state === "partial"
                        ? "一部支払"
                        : payment?.state === "cancelled"
                          ? "取消済み"
                          : "支払予定",
                  ] as const,
              ),
            ]
          : [],
      ),
    ),
  );
  const fee = feeLabels[row.feeKind as keyof typeof feeLabels] ?? feeLabels.unknown;
  return (
    <>
      <PageHeader
        title={row.work}
        meta={`${row.partner.name}${row.partner.isIndividual === null ? "" : row.partner.isIndividual ? "（個人）" : "（法人）"} · ${formatDate(row.startsOn)} – ${formatDate(row.effectiveEnd)} · ${compensationLabels[row.compensationKind as keyof typeof compensationLabels]} ${yen(row.rate)}${row.cancelledAt ? " · 取消済み" : ""}`}
        actions={
          <>
            <ButtonLink
              size="sm"
              variant="secondary"
              href={`/documents/${row.contractDocument.id}`}
            >
              契約書
            </ButtonLink>
            {row.cancelledAt ? null : (
              <ContractEditSheet
                id={row.id}
                values={{
                  work: row.work,
                  rate: String(row.rate),
                  receiptDay: row.receiptDay,
                  receiptPlace: row.receiptPlace,
                  inspectionRequired: row.inspectionRequired,
                  inspectionCondition: row.inspectionCondition,
                  closingDay: row.closingDay,
                  dueMonths: row.dueMonths,
                  dueDay: row.dueDay,
                  feeKind: row.feeKind,
                }}
              />
            )}
          </>
        }
        back={{ href: "/payables/contracts", label: "業務委託の契約" }}
      />
      <Renewal row={row} today={today} documents={documents} />
      <Details row={row} today={today} documents={documents} />
      <Payments
        row={row}
        today={today}
        invoices={invoices}
        paymentStates={paymentStates}
        taxes={categories.map(({ code, name }) => ({ id: code, label: name }))}
      />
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
    </>
  );
}
