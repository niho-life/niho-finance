import {
  FIXED_ASSET_STATUS_LABELS,
  listFixedAssets,
  loadFixedAssetSchedules,
  loadCurrentFiscalYear,
  todayInJapan,
  loadScheduleYears,
  type FixedAssetListRow,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { authorize, currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatAmountDisplay, formatDate, formatYenDisplay } from "@/lib/format";
import { AnnualSchedule } from "./_components/annual-schedule";
import { methodLabel } from "./_components/asset-kit";

export const metadata: Metadata = { title: "固定資産台帳" };

const COLUMNS = {
  columns: "minmax(0,1.4fr) minmax(0,1fr) 92px 112px minmax(0,1.2fr) 120px minmax(64px,0.6fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

function methodText(row: FixedAssetListRow): string {
  const label = methodLabel(row.method, row.cost);
  return row.usefulLifeYears !== null ? `${label}（${row.usefulLifeYears} 年）` : label;
}

function AssetRow({ row, viewer }: { row: FixedAssetListRow; viewer: boolean }) {
  const voided = row.status === "voided";
  const status = FIXED_ASSET_STATUS_LABELS[row.status];
  return (
    <TableRow {...COLUMNS} muted={voided} className="relative hover:bg-black/[0.02]">
      <Td>
        {viewer ? (
          row.name
        ) : (
          <Link
            href={`/closing/assets/${row.id}`}
            className="font-semibold break-words after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
          >
            {row.name}
          </Link>
        )}
      </Td>
      <Td sm="hide" className="truncate text-[13px]">
        {row.accountName}
      </Td>
      <Td sm="hide" className="num text-[13px]">
        {formatDate(row.acquisitionDate)}
      </Td>
      <Td sm="hide" align="right">
        {formatYenDisplay(row.cost)}
      </Td>
      <Td sm="hide" className="text-[13px]">
        {methodText(row)}
      </Td>
      <Td align="right" className="font-bold">
        {formatAmountDisplay(row.bookValue)}
      </Td>
      <Td sm="hide" className="text-[12px] text-muted">
        {status}
      </Td>
      <span role="cell" className="col-span-full min-w-0 text-[12px] text-muted md:hidden">
        {row.accountName} · <span className="num">{formatDate(row.acquisitionDate)}</span>
        {row.status !== "active" ? ` · ${status}` : ""}
      </span>
    </TableRow>
  );
}

/** 固定資産台帳 (16 §5): newest acquisition first; voided registrations folded. */
export default async function FixedAssetsPage({ searchParams }: PageProps<"/closing/assets">) {
  await authorize("viewer", { registerFirstOwner: false });
  const user = await currentUser();
  const viewer = user.state !== "unregistered" && user.role === "viewer";
  const query = await searchParams;
  const schedule = query.view === "schedule";
  const prisma = await db();
  const showAll = query.scope === "all" || query.voided === "1";
  const years = await loadScheduleYears(prisma);
  const year =
    years.find((candidate) => String(candidate.no) === query.year) ??
    (await loadCurrentFiscalYear(prisma, todayInJapan()));
  const [list, assets] = await Promise.all([
    listFixedAssets(prisma, { includeVoided: showAll, today: year?.endDate }),
    schedule ? loadFixedAssetSchedules(prisma) : [],
  ]);
  const rows = list.rows.filter(
    (row) => (!year || row.acquisitionDate <= year.endDate) && (showAll || row.status === "active"),
  );
  function href(view: "ledger" | "schedule", all = showAll) {
    const params = new URLSearchParams({ view });
    if (year) params.set("year", String(year.no));
    if (all) params.set("scope", "all");
    return `/closing/assets?${params}`;
  }
  const register = viewer ? null : (
    <ButtonLink href="/closing/assets/new" variant="primary" size="sm">
      固定資産を登録
    </ButtonLink>
  );
  // 償却資産申告 (§14.4): a January task, entered from the ledger rather than the checklist.
  const returnLink = (
    <ButtonLink href="/closing/assets/return" variant="secondary" size="sm">
      償却資産申告を開く
    </ButtonLink>
  );
  const bookValueHeader = list.fiscalYear
    ? `帳簿価額（第 ${list.fiscalYear.no} 期末・円）`
    : "帳簿価額（円）";

  return (
    <>
      <PageHeader
        title="固定資産台帳"
        back={viewer ? undefined : { href: "/closing?tab=year-end", label: "決算" }}
        actions={
          !viewer ? (
            <>
              {returnLink}
              {register}
            </>
          ) : undefined
        }
      />
      <nav aria-label="固定資産台帳の表示" className="mb-3 flex gap-2">
        <Link
          className="control px-3 aria-[current=page]:font-bold"
          href={href("ledger")}
          aria-current={!schedule ? "page" : undefined}
        >
          台帳
        </Link>
        <Link
          className="control px-3 aria-[current=page]:font-bold"
          href={href("schedule")}
          aria-current={schedule ? "page" : undefined}
        >
          年度別の償却予定
        </Link>
      </nav>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {year ? (
          <>
            <form action="/closing/assets" className="flex items-end gap-2">
              <input type="hidden" name="view" value={schedule ? "schedule" : "ledger"} />
              {showAll ? <input type="hidden" name="scope" value="all" /> : null}
              <label className="flex flex-col gap-1 text-[13px] font-bold">
                会計期間
                <select name="year" defaultValue={year.no} className="control">
                  {years
                    .slice()
                    .reverse()
                    .map((candidate) => (
                      <option key={candidate.id} value={candidate.no}>
                        第 {candidate.no} 期
                      </option>
                    ))}
                </select>
              </label>
              <Button type="submit" size="sm" variant="secondary">
                表示する
              </Button>
            </form>
            <form action="/closing/assets/export" aria-label="書き出し" className="flex gap-2">
              <input type="hidden" name="view" value={schedule ? "schedule" : "ledger"} />
              <input type="hidden" name="year" value={year.no} />
              <Button type="submit" name="format" value="csv" size="sm" aria-label="CSV に書き出す">
                CSV
              </Button>
              <Button type="submit" name="format" value="pdf" size="sm" aria-label="PDF に書き出す">
                PDF
              </Button>
            </form>
          </>
        ) : null}
        {schedule ? null : (
          <nav aria-label="台帳の対象" className="flex flex-wrap gap-2">
            <Link
              href={href("ledger", false)}
              className="control px-3 aria-[current=page]:font-bold"
              aria-current={!showAll ? "page" : undefined}
            >
              使用中だけ
            </Link>
            <Link
              href={href("ledger", true)}
              className="control px-3 aria-[current=page]:font-bold"
              aria-current={showAll ? "page" : undefined}
            >
              すべて
            </Link>
          </nav>
        )}
      </div>
      {schedule ? (
        <AnnualSchedule assets={assets} viewer={viewer} from={year?.startDate} />
      ) : rows.length === 0 ? (
        <EmptyState title={showAll ? "固定資産がありません" : "使用中の固定資産がありません"} />
      ) : (
        <>
          <Table label="固定資産台帳">
            <TableHead {...COLUMNS}>
              <Th>名称</Th>
              <Th sm="hide">科目</Th>
              <Th sm="hide">取得日</Th>
              <Th align="right" sm="hide">
                取得価額（円）
              </Th>
              <Th sm="hide">償却方法（耐用年数）</Th>
              <Th align="right">{bookValueHeader}</Th>
              <Th sm="hide">状態</Th>
            </TableHead>
            {rows.map((row) => (
              <AssetRow key={row.id} row={row} viewer={viewer} />
            ))}
          </Table>
          <p className="mt-2 text-[12px] text-muted">
            帳簿価額は選んだ期の期末の額です（計上していない償却は予定の額で数えます）。
          </p>
        </>
      )}
    </>
  );
}
