import { OwnDetail } from "@/lib/own/detail";
import { BooksLink } from "@/components/app-shell/books-context";
import { payrollVisibility } from "@/lib/authz";
import {
  getPartner,
  getPartnerDirectory,
  listServiceContracts,
  loadReportSource,
  todayInJapan,
} from "@niho-finance/db";
import { PARTNER_KIND_LABELS, type CalendarDate, type Money } from "@niho-finance/ledger";
import {
  buildPartnerSummary,
  type PartnerBalances,
  type ReportFiscalYear,
  type ReportPeriod,
} from "@niho-finance/reports";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { db, loadCompanyFeatures } from "@/lib/data";
import { requireSetupReady } from "@/lib/shell";
import { authorize } from "@/lib/authz";
import { formatAmountDisplay, formatDate, formatPeriod } from "@/lib/format";
import { segmentName } from "../../../reports/_lib/format";
import { reportHref } from "../../../reports/_lib/query";
import { PartnerDirectoryFields } from "../directory-fields";

export const metadata: Metadata = { title: "取引先の詳細" };

const COLUMNS = { columns: "minmax(0,1fr) 10rem", mobileColumns: "minmax(0,1fr) 8rem" };

function yearPeriod(fiscalYear: ReportFiscalYear): ReportPeriod {
  return {
    fiscalYear,
    preset: "year",
    from: fiscalYear.startDate,
    to: fiscalYear.endDate,
    segmentId: null,
  };
}

/** The year's start through today (inside the year): the ledger then ends on today's balance. */
function balancePeriod(fiscalYear: ReportFiscalYear, today: CalendarDate): ReportPeriod {
  const to =
    today < fiscalYear.startDate
      ? fiscalYear.startDate
      : today > fiscalYear.endDate
        ? fiscalYear.endDate
        : today;
  return { fiscalYear, preset: "custom", from: fiscalYear.startDate, to, segmentId: null };
}

function Amount({ value, href }: { value: Money; href?: string | null }) {
  return href ? (
    <Link href={href} className="underline-offset-4 hover:underline" prefetch={false}>
      {formatAmountDisplay(value)}
    </Link>
  ) : (
    formatAmountDisplay(value)
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] font-bold text-muted">{label}</dt>
      <dd className="truncate text-[14px]">{children}</dd>
    </div>
  );
}

/**
 * 取引先の詳細 (14-reports §15.5): the partner's settings (read-only; edited in the list) and the
 * year containing today: 収益 ・ 費用 ・ 未入金 ・ 未払, each leading to 集計 or the general ledger.
 */
export default async function PartnerDetailPage({ params }: PageProps<"/settings/partners/[id]">) {
  await authorize("accountant", { registerFirstOwner: false });
  await requireSetupReady();
  const { id } = await params;
  const prisma = await db();
  const [partner, directory] = await Promise.all([
    getPartner(prisma, id),
    getPartnerDirectory(prisma, id),
  ]);
  if (!partner || !directory) notFound();
  if (directory.mergedIntoId) redirect(`/settings/partners/${directory.mergedIntoId}`);
  const [source, contracts, features] = await Promise.all([
    loadReportSource(prisma, await payrollVisibility()),
    listServiceContracts(prisma, id),
    loadCompanyFeatures(),
  ]);
  const today = todayInJapan();
  const aliases = new Set(directory.aliases.map((alias) => alias.id));
  const partnerSource = aliases.size
    ? {
        ...source,
        entries: source.entries.map((entry) => ({
          ...entry,
          lines: entry.lines.map((line) =>
            line.partnerId && aliases.has(line.partnerId)
              ? { ...line, partnerId: partner.id }
              : line,
          ),
        })),
      }
    : source;
  const summary = buildPartnerSummary(partnerSource, partner.id, { today });
  const fiscalYear = summary.fiscalYear;

  const account = source.accounts.find((candidate) => candidate.id === partner.defaultAccountId);
  const tax = source.taxCategories.find(
    (candidate) => candidate.code === partner.defaultTaxCategoryCode,
  );
  const year = fiscalYear ? yearPeriod(fiscalYear) : null;
  const balances = fiscalYear ? balancePeriod(fiscalYear, today) : null;
  const sideHref = (side: "revenue" | "expense") =>
    year && !aliases.size
      ? reportHref("breakdown", year, { axis: "account", side, partner: partner.id })
      : null;

  const balanceRows = (label: string, value: PartnerBalances) => [
    <TableRow key={label} {...COLUMNS} className="font-bold">
      <Td>{label}</Td>
      <Td align="right">{formatAmountDisplay(value.total)}</Td>
    </TableRow>,
    ...value.rows.map((row) => (
      <TableRow key={`${label}:${row.account.id}`} {...COLUMNS}>
        <Td className="truncate pl-4 text-[13px] text-muted">
          {row.account.code} {row.account.name}
        </Td>
        <Td align="right">
          <Amount
            value={row.balance}
            href={
              balances && !aliases.size
                ? reportHref("ledger", balances, { account: row.account.id, partner: partner.id })
                : null
            }
          />
        </Td>
      </TableRow>
    )),
  ];

  const { books } = await loadCompanyFeatures();
  return (
    <>
      <PageHeader
        title={partner.name}
        meta={`${PARTNER_KIND_LABELS[partner.kind]}${partner.isActive ? "" : " · 無効"}`}
        back={{ href: "/settings/partners", label: "取引先" }}
        actions={
          books ? (
            <ButtonLink href={`/entries?partner=${partner.id}`} variant="secondary" size="sm">
              仕訳を見る
            </ButtonLink>
          ) : undefined
        }
      />

      <PartnerDirectoryFields id={id} data={directory} />
      {books && directory.aliases.length ? (
        <section className="mb-6" aria-labelledby="partner-aliases">
          <h2 id="partner-aliases" className="mb-1 font-bold">
            別名
          </h2>
          <ul className="grid gap-1 text-sm">
            {directory.aliases.map((alias) => (
              <li key={alias.id}>
                <BooksLink
                  className="underline underline-offset-4"
                  href={`/entries?partner=${alias.id}`}
                >
                  {alias.name} の仕訳を見る
                </BooksLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {contracts.length ? (
        <section className="mb-6">
          <h2 className="mb-1 font-bold">業務委託の契約</h2>
          <ul className="grid gap-1 text-sm">
            {contracts.map((contract) => (
              <li key={contract.id}>
                <Link
                  href={`/payables/contracts/${contract.id}`}
                  className="break-words underline underline-offset-4"
                >
                  {contract.work}（{formatPeriod(contract.startsOn, contract.endsOn)}）
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="partner-settings" className="mb-6">
        <h2 id="partner-settings" className="sr-only">
          取引先の設定
        </h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          <Field label="区分">{PARTNER_KIND_LABELS[partner.kind]}</Field>
          <Field label="カナ">{partner.nameKana ?? "—"}</Field>
          <Field label="登録番号">
            <span className="num">{partner.invoiceRegistrationNumber ?? "—"}</span>
          </Field>
          <Field label="既定の科目">{account ? `${account.code} ${account.name}` : "—"}</Field>
          {features.segments ? (
            <Field label="既定のセグメント">
              {partner.defaultSegmentId
                ? segmentName(source.segments, partner.defaultSegmentId)
                : "—"}
            </Field>
          ) : null}
          <Field label="既定の税区分">{tax?.name ?? "—"}</Field>
        </dl>
        <p className="mt-2 text-[12px] text-muted">
          <Link href="/settings/partners" className="mx-0.5 underline underline-offset-4">
            一覧で編集する
          </Link>
        </p>
      </section>

      {books ? (
        <section aria-labelledby="partner-year" className="max-w-xl">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="partner-year" className="text-[15px] font-extrabold">
              {fiscalYear ? `第${fiscalYear.no}期` : "今期"}
            </h2>
            {fiscalYear ? (
              <span className="text-[12px] text-muted">
                {formatPeriod(fiscalYear.startDate, fiscalYear.endDate)}
              </span>
            ) : null}
          </div>
          <Link
            href={`/reports/aging?${new URLSearchParams({ partner: id })}`}
            className="mb-2 inline-block text-[13px] font-bold underline"
          >
            取引先ごとの残高を見る
          </Link>
          <Table label="今期の収益・費用・未入金・未払">
            <TableHead {...COLUMNS}>
              <Th>項目</Th>
              <Th align="right">金額（円）</Th>
            </TableHead>
            <TableRow {...COLUMNS}>
              <Td>収益</Td>
              <Td align="right">
                <Amount value={summary.revenue} href={sideHref("revenue")} />
              </Td>
            </TableRow>
            <TableRow {...COLUMNS}>
              <Td>費用</Td>
              <Td align="right">
                <Amount value={summary.expense} href={sideHref("expense")} />
              </Td>
            </TableRow>
            {balanceRows(`未入金（${formatDate(today)} 時点）`, summary.receivables)}
            {balanceRows(`未払（${formatDate(today)} 時点）`, summary.payables)}
          </Table>
        </section>
      ) : null}
      <OwnDetail on="partner" id={id} />
    </>
  );
}
