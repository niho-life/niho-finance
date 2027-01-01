import { assetReturn } from "./_lib/return";
import {
  FIXED_ASSET_STATUS_LABELS,
  listFixedAssets,
  loadAssetReconciliation,
  loadFixedAssetLedger,
  type FixedAssetLedgerRow,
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
  columns: "minmax(0,1.4fr) minmax(0,1fr) 92px 100px minmax(0,1.2fr) 112px 98px 112px",
  mobileColumns: "minmax(0,1fr) auto",
};

const SEGMENT_GROUP = "inline-flex rounded-lg border border-border bg-surface-2 p-0.5";
const SEGMENT_LINK =
  "inline-flex min-h-8 items-center rounded-md border border-transparent px-2.5 text-[13px] font-semibold text-muted hover:text-text aria-[current=page]:border-border aria-[current=page]:bg-surface aria-[current=page]:text-text";

function methodText(row: FixedAssetListRow): string {
  const label = methodLabel(row.method, row.cost);
  return row.usefulLifeYears !== null ? `${label}（${row.usefulLifeYears} 年）` : label;
}

function AssetRow({
  row,
  ledger,
  viewer,
  periodEnd,
  suffix,
}: {
  row: FixedAssetListRow;
  ledger?: FixedAssetLedgerRow;
  viewer: boolean;
  periodEnd?: string;
  suffix: string;
}) {
  const voided = row.status === "voided";
  const disposed =
    row.disposedAt && (!periodEnd || row.disposedAt <= periodEnd) ? row.disposedAt : null;
  const status = voided
    ? FIXED_ASSET_STATUS_LABELS.voided
    : disposed
      ? `${FIXED_ASSET_STATUS_LABELS[row.status]} ${formatDate(disposed)}`
      : null;
  // The accounting ledger omits rows with all-zero amounts. An asset still in use can have one.
  const noMovement = !voided && !disposed && periodEnd ? 0n : undefined;
  return (
    <TableRow {...COLUMNS} muted={voided} className="relative hover:bg-black/[0.02]">
      <Td>
        {viewer ? (
          row.name
        ) : (
          <Link
            href={`/closing/assets/${row.id}${suffix}`}
            className="font-semibold break-words after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
          >
            {row.name}
          </Link>
        )}
        {ledger?.carriedAccumulated !== null && ledger?.carriedAccumulated !== undefined && (
          <span className="block text-xs text-muted">
            期首の償却累計額 {formatYenDisplay(ledger.accumulatedBefore)} 円
          </span>
        )}
        {status ? <span className="hidden text-[11px] text-muted md:block">{status}</span> : null}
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
      <Td sm="hide" align="right">
        {formatAmountDisplay(ledger?.openingBookValue ?? noMovement)}
      </Td>
      <Td sm="hide" align="right">
        {formatAmountDisplay(ledger?.depreciation ?? noMovement)}
      </Td>
      <Td align="right" className="font-bold">
        {formatAmountDisplay(ledger?.closingBookValue ?? (periodEnd ? noMovement : row.bookValue))}
      </Td>
      <span role="cell" className="col-span-full min-w-0 text-[12px] text-muted md:hidden">
        {row.accountName} · <span className="num">{formatDate(row.acquisitionDate)}</span>
        {status ? ` · ${status}` : ""}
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
  const { handover, suffix, back } = assetReturn(query.from);
  const schedule = query.view === "schedule";
  const prisma = await db();
  const showAll = query.scope === "all" || query.voided === "1";
  const years = await loadScheduleYears(prisma);
  const year =
    years.find((candidate) => String(candidate.no) === query.year) ??
    (await loadCurrentFiscalYear(prisma, todayInJapan())) ??
    years.at(-1);
  const [reconciliation, list, assets, ledger] = await Promise.all([
    loadAssetReconciliation(prisma),
    listFixedAssets(prisma, { includeVoided: showAll, today: year?.endDate }),
    schedule ? loadFixedAssetSchedules(prisma) : [],
    !schedule && year ? loadFixedAssetLedger(prisma, year.id) : null,
  ]);
  const rows = list.rows.filter(
    (row) =>
      (!year || row.acquisitionDate <= year.endDate) &&
      (showAll ||
        (row.status !== "voided" &&
          (row.disposedAt === null || (year && row.disposedAt > year.endDate)))),
  );
  function href(view: "ledger" | "schedule", all = showAll) {
    const params = new URLSearchParams({ view });
    if (handover) params.set("from", "handover");
    if (year) params.set("year", String(year.no));
    if (all) params.set("scope", "all");
    return `/closing/assets?${params}`;
  }
  const register = viewer ? null : (
    <ButtonLink href={`/closing/assets/new${suffix}`} variant="primary" size="sm">
      固定資産を登録
    </ButtonLink>
  );
  // 償却資産申告 (§14.4): a January task, entered from the ledger rather than the checklist.
  const returnLink = (
    <ButtonLink href="/closing/assets/return" variant="secondary" size="sm">
      償却資産申告を開く
    </ButtonLink>
  );
  const ledgerByAsset = new Map<string, FixedAssetLedgerRow>();
  for (const row of ledger?.rows ?? []) ledgerByAsset.set(row.assetId, row);
  const totals = rows.reduce(
    (sum, row) => {
      const period = ledgerByAsset.get(row.id);
      if (row.status !== "voided") sum.cost += row.cost;
      sum.opening += period?.openingBookValue ?? 0n;
      sum.depreciation += period?.depreciation ?? 0n;
      sum.closing += period?.closingBookValue ?? 0n;
      return sum;
    },
    { cost: 0n, opening: 0n, depreciation: 0n, closing: 0n },
  );

  return (
    <>
      <PageHeader
        title="固定資産"
        meta={
          year
            ? `第 ${year.no} 期（${formatDate(year.startDate)} 〜 ${formatDate(year.endDate)}）`
            : undefined
        }
        back={
          handover ? back : viewer ? undefined : { href: "/closing?tab=year-end", label: "決算" }
        }
        actions={
          <>
            {year ? (
              <details className="relative">
                <summary className="control flex cursor-pointer list-none items-center px-3 text-[13px] font-semibold [&::-webkit-details-marker]:hidden">
                  書き出す
                </summary>
                <form
                  action="/closing/assets/export"
                  aria-label="固定資産の書き出し"
                  className="absolute right-0 z-20 mt-1 flex min-w-36 flex-col gap-1 rounded-lg border border-border bg-surface p-2 shadow-float"
                >
                  <input type="hidden" name="view" value={schedule ? "schedule" : "ledger"} />
                  <input type="hidden" name="year" value={year.no} />
                  <input type="hidden" name="scope" value={showAll ? "all" : "active"} />
                  <Button type="submit" name="format" value="csv" size="sm" variant="ghost">
                    CSV に書き出す
                  </Button>
                  <Button type="submit" name="format" value="pdf" size="sm" variant="ghost">
                    PDF に書き出す
                  </Button>
                </form>
              </details>
            ) : null}
            {!viewer ? (
              <>
                {returnLink}
                <ButtonLink href={`/closing/assets/import${suffix}`} variant="secondary" size="sm">
                  まとめて登録
                </ButtonLink>
                {register}
              </>
            ) : null}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <nav aria-label="固定資産台帳の表示" className={SEGMENT_GROUP}>
          <Link
            className={SEGMENT_LINK}
            href={href("ledger")}
            aria-current={!schedule ? "page" : undefined}
          >
            台帳
          </Link>
          <Link
            className={SEGMENT_LINK}
            href={href("schedule")}
            aria-current={schedule ? "page" : undefined}
          >
            年度別の償却予定
          </Link>
        </nav>
        {schedule ? null : (
          <nav aria-label="台帳の対象" className={SEGMENT_GROUP}>
            <Link
              href={href("ledger", false)}
              className={SEGMENT_LINK}
              aria-current={!showAll ? "page" : undefined}
            >
              使用中だけ
            </Link>
            <Link
              href={href("ledger", true)}
              className={SEGMENT_LINK}
              aria-current={showAll ? "page" : undefined}
            >
              すべて
            </Link>
          </nav>
        )}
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
          </>
        ) : null}
      </div>
      {reconciliation && (
        <section className="mb-5">
          <h2 className="mb-2 text-sm font-bold">開始残高との照合</h2>
          {reconciliation.matched ? (
            <p className="text-sm">開始残高と一致</p>
          ) : (
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface-2">
                  <tr>
                    {["科目", "開始残高", "台帳", "差額"].map((label) => (
                      <th key={label} className="p-2 text-right first:text-left">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {reconciliation.rows.map((row) => (
                    <tr key={row.code} className="border-t border-border">
                      <th className="p-2 text-left">{row.name}</th>
                      {[row.opening, row.ledger, row.difference].map((amount, i) => (
                        <td key={i} className="num p-2 text-right">
                          {formatYenDisplay(amount)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {reconciliation.direct && (
                <p className="mt-2 text-sm">
                  減価償却累計額の開始残高が 0 円です。直接法で記帳していた場合は、
                  <Link href="/settings/fiscal-years/opening" className="underline">
                    開始残高
                  </Link>
                  を取得価額と減価償却累計額に分けて登録してください
                </p>
              )}
            </div>
          )}
        </section>
      )}
      {schedule ? (
        <AnnualSchedule assets={assets} viewer={viewer} from={year?.startDate} />
      ) : rows.length === 0 ? (
        <EmptyState title={showAll ? "固定資産がありません" : "使用中の固定資産がありません"} />
      ) : (
        <>
          <Table label="固定資産台帳" minWidth={960}>
            <TableHead {...COLUMNS}>
              <Th>名称</Th>
              <Th sm="hide">科目</Th>
              <Th sm="hide">取得日</Th>
              <Th align="right" sm="hide">
                取得価額（円）
              </Th>
              <Th sm="hide">償却方法（耐用年数）</Th>
              <Th align="right" sm="hide">
                期首帳簿価額（円）
              </Th>
              <Th align="right" sm="hide">
                当期の償却（円）
              </Th>
              <Th align="right">期末帳簿価額（円）</Th>
            </TableHead>
            {rows.map((row) => (
              <AssetRow
                key={row.id}
                row={row}
                suffix={suffix}
                ledger={ledgerByAsset.get(row.id)}
                periodEnd={year?.endDate}
                viewer={viewer}
              />
            ))}
            <TableRow {...COLUMNS} className="bg-surface-2 font-bold">
              <Td>合計（{rows.length} 件）</Td>
              <Td sm="hide" />
              <Td sm="hide" />
              <Td sm="hide" align="right">
                {formatYenDisplay(totals.cost)}
              </Td>
              <Td sm="hide" />
              <Td sm="hide" align="right">
                {year ? formatYenDisplay(totals.opening) : "—"}
              </Td>
              <Td sm="hide" align="right">
                {year ? formatYenDisplay(totals.depreciation) : "—"}
              </Td>
              <Td align="right">{year ? formatYenDisplay(totals.closing) : "—"}</Td>
            </TableRow>
          </Table>
          <p className="mt-2 text-[12px] text-muted">
            台帳には選んだ期の帳簿価額と計上済みの償却を表示します。今後の金額は「年度別の償却予定」で確認できます。
          </p>
        </>
      )}
    </>
  );
}
