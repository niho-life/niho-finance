import { payrollVisibility } from "@/lib/authz";
import { listRecentExportsWithPackages, loadReportSource, todayInJapan } from "@niho-finance/db";
import { fiscalYearOn } from "@niho-finance/reports";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { currentUser } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { displayActor, formatPeriod } from "@/lib/format";
import { formatDateTime, segmentName } from "../../reports/_lib/format";
import { ExportContents, type ExportContent } from "./_components/export-contents";
import { JournalExportForm } from "./_components/journal-export-form";
import { EXPORT_ERRORS, EXPORT_FORMAT_LABELS, EXPORT_KIND_LABELS } from "./labels";

export const metadata: Metadata = { title: "書き出しとバックアップ" };

const RECENT_COLUMNS = {
  columns: "9.5rem minmax(6.5rem,1fr) 7.5rem minmax(11rem,1.8fr) minmax(5rem,0.8fr)",
  mobileColumns: "auto minmax(0,1fr)",
};

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-t border-border pt-5 pb-7">
      <h2 id={id} className="text-[15px] font-extrabold">
        {title}
      </h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * 設定 › 書き出しとバックアップ (14-reports §10): one GET form per export; 「書き出す」 downloads the
 * file (`/settings/export/download`). Every download is in the audit log and in 最近の書き出し.
 * 閲覧 sees the exports of the books only (freee・弥生・beancount, 23 §3.4), with the way back to 会計帳簿.
 */
export default async function ExportSettingsPage({ searchParams }: PageProps<"/settings/export">) {
  const { error } = await searchParams;
  const { books } = await loadCompanyFeatures();
  const user = await currentUser();
  const viewer = user.state === "unregistered" || user.role === "viewer";
  const prisma = await db();
  const visibility = await payrollVisibility();
  const source = await loadReportSource(prisma, visibility);
  const recent = viewer
    ? []
    : (await listRecentExportsWithPackages(prisma)).filter(
        (row) => books || row.kind === "documents" || row.kind === "backup",
      );
  const years = [...source.fiscalYears].sort((a, b) => a.no - b.no);
  const current = fiscalYearOn(years, todayInJapan()) ?? (books ? undefined : years.at(-1));
  const yearOptions = years.map((year) => ({
    no: year.no,
    label: `第${year.no}期 ${formatPeriod(year.startDate, year.endDate)}`,
    startDate: year.startDate,
    endDate: year.endDate,
  }));
  const errorMessage = typeof error === "string" ? EXPORT_ERRORS[error] : undefined;

  const catalog: ExportContent[] = [
    {
      name: "freee 会計",
      format: "CSV / 警告付き ZIP",
      encoding: "UTF-8（既定）",
      contents: "仕訳・取消・反対仕訳",
    },
    {
      name: "弥生会計",
      format: "CSV",
      encoding: "Shift_JIS（既定）",
      contents: "仕訳・取消・反対仕訳",
    },
    { name: "beancount", format: "テキスト", encoding: "UTF-8", contents: "会計帳簿" },
    {
      name: "受け渡しパッケージ",
      format: "ZIP",
      contents: "帳簿・決算書・証憑索引・証憑のファイル（任意）",
    },
    ...(viewer
      ? []
      : [
          { name: "証憑一式", format: "ZIP", contents: "索引 CSV・証憑のファイル" },
          ...(visibility.payrollDetail
            ? [{ name: "バックアップ", format: "ZIP", contents: "設定・仕訳・明細・証憑の情報" }]
            : []),
          {
            name: "決算・申告",
            format: "PDF / CSV / HTML",
            contents: "決算書・申告用データ・決算公告",
          },
        ]),
  ];
  return (
    <>
      <PageHeader
        title={viewer ? "書き出し" : "書き出しとバックアップ"}
        back={
          viewer && !books
            ? { href: "/export", label: "仕訳の書き出し" }
            : viewer
              ? { href: "/books?tab=reports", label: "帳簿" }
              : { href: "/settings", label: "設定" }
        }
      />
      {errorMessage ? (
        <p role="alert" className="mb-4 rounded-card bg-warn-soft px-4 py-3 text-[14px] text-warn">
          {errorMessage}
        </p>
      ) : null}

      {books && (
        <>
          <ExportContents label="書き出せるもの" entries={catalog} />
          <Section id="export-journal" title="仕訳の書き出し">
            <JournalExportForm years={yearOptions} defaultYear={current?.no ?? null} />
          </Section>

          <Section id="export-beancount" title="beancount">
            <form
              method="get"
              action="/settings/export/download"
              className="flex flex-wrap items-end gap-3"
            >
              <input type="hidden" name="kind" value="beancount" />
              <FormField label="期" htmlFor="beancount-fy" className="w-full sm:w-80">
                <Select
                  id="beancount-fy"
                  name="fy"
                  defaultValue={current ? String(current.no) : "all"}
                >
                  {yearOptions.map((year) => (
                    <option key={year.no} value={year.no}>
                      {year.label}
                    </option>
                  ))}
                  <option value="all">全期間</option>
                </Select>
              </FormField>
              <Button type="submit" variant="primary">
                書き出す
              </Button>
            </form>
          </Section>

          <Section id="export-package" title="受け渡しパッケージ">
            <ButtonLink href="/settings/export/package" variant="primary">
              受け渡しパッケージを開く
            </ButtonLink>
          </Section>
        </>
      )}
      {viewer ? null : (
        <>
          <Section id="export-documents" title="証憑一式">
            <form
              method="get"
              action="/settings/export/download"
              className="flex flex-wrap items-end gap-3"
            >
              <input type="hidden" name="kind" value="documents" />
              <input type="hidden" name="fy" value="custom" />
              <FormField label="開始日" htmlFor="documents-from" className="w-full sm:w-44">
                <Input
                  id="documents-from"
                  type="date"
                  name="from"
                  required
                  defaultValue={current?.startDate}
                />
              </FormField>
              <FormField label="終了日" htmlFor="documents-to" className="w-full sm:w-44">
                <Input
                  id="documents-to"
                  type="date"
                  name="to"
                  required
                  defaultValue={
                    !books && current && current.endDate < todayInJapan()
                      ? todayInJapan()
                      : current?.endDate
                  }
                />
              </FormField>
              <Button type="submit" variant="primary">
                書き出す
              </Button>
            </form>
          </Section>

          <Section id="export-backup" title="バックアップ">
            {visibility.payrollDetail ? (
              <form method="get" action="/settings/export/download">
                <input type="hidden" name="kind" value="backup" />
                <Button type="submit" variant="primary">
                  今すぐ書き出す
                </Button>
              </form>
            ) : (
              <p>全データの控えには給与を扱う権限が必要です</p>
            )}
          </Section>

          {books && (
            <Section id="export-statements" title="決算書と申告用データ">
              <div className="flex flex-wrap items-center gap-2">
                <ButtonLink href="/closing/statements" variant="primary">
                  決算書を開く
                </ButtonLink>
                <ButtonLink href="/closing/statements/consumption-tax">
                  消費税の集計を開く
                </ButtonLink>
              </div>
            </Section>
          )}
          <section aria-labelledby="export-recent" className="border-t border-border pt-5">
            <h2 id="export-recent" className="mb-3 text-[15px] font-extrabold">
              最近の書き出し
            </h2>
            {recent.length === 0 ? (
              <EmptyState
                title="書き出しの記録はまだありません"
                action={
                  books && (
                    <ButtonLink href="/books?tab=reports" size="sm">
                      帳簿を開く
                    </ButtonLink>
                  )
                }
              />
            ) : (
              <Table label="最近の書き出し">
                <TableHead {...RECENT_COLUMNS}>
                  <Th>日時</Th>
                  <Th>種類</Th>
                  <Th sm="hide">形式</Th>
                  <Th>期間</Th>
                  <Th sm="hide">実行者</Th>
                </TableHead>
                {recent.map((row) => {
                  const format = EXPORT_FORMAT_LABELS[row.format] ?? row.format;
                  const range =
                    row.from && row.to
                      ? `${row.fiscalYearNo ? `第${row.fiscalYearNo}期 ` : ""}${formatPeriod(row.from, row.to)}`
                      : "全期間";
                  const segment = row.segment
                    ? ` · ${segmentName(source.segments, row.segment)}`
                    : "";
                  return (
                    <TableRow key={row.id} {...RECENT_COLUMNS}>
                      <Td className="num text-[13px] text-muted">{formatDateTime(row.at)}</Td>
                      <Td className="font-bold">{EXPORT_KIND_LABELS[row.kind] ?? "書き出し"}</Td>
                      <Td sm="hide" className="text-[13px]">
                        {row.encoding === "sjis" ? `${format}（Shift_JIS）` : format}
                      </Td>
                      <Td sm="full" className="num text-[13px]">
                        {range}
                        {segment}
                      </Td>
                      <Td sm="hide" className="truncate text-[13px] text-muted">
                        {displayActor(row.actor)}
                      </Td>
                    </TableRow>
                  );
                })}
              </Table>
            )}
          </section>
        </>
      )}
    </>
  );
}
