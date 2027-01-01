import { loadJournalExports } from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { currentUser, payrollVisibility } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { displayActor, formatDate, formatDateTime, formatAmountDisplay } from "@/lib/format";
import { ExportControls, HistoryActions, AccountNames } from "./controls";

export const metadata = { title: "仕訳の書き出し" };
const pendingColumns = {
  columns: "108px minmax(0,1fr) 140px",
  mobileColumns: "minmax(0,1fr) auto",
};
const historyColumns = {
  columns: "80px 155px 72px 76px minmax(0,1fr) 215px",
  mobileColumns: "minmax(0,1fr) auto",
};

export default async function ExportPage({ searchParams }: PageProps<"/export">) {
  if ((await loadCompanyFeatures()).books) notFound();
  const user = await currentUser();
  const viewer = user.state === "unregistered" || user.role === "viewer";
  const requested = Number((await searchParams).page);
  const { entries, history, accounts, page, pageCount, total, canExport } =
    await loadJournalExports(
      await db(),
      await payrollVisibility(),
      Number.isSafeInteger(requested) ? requested : 1,
    );
  const latest = history.find((item) => !item.cancelledAt);
  const writable = canExport && !viewer;
  return (
    <>
      <PageHeader title={metadata.title} />
      <section className="mb-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold">未渡しの仕訳</h2>
          {!viewer && !canExport ? (
            <p className="text-sm text-muted">書き出しには給与の閲覧権限が要ります</p>
          ) : (
            writable && total > 0 && <ExportControls format={history[0]?.format ?? "freee"} />
          )}
        </div>
        {total === 0 ? (
          <EmptyState title="未渡しの仕訳はありません" />
        ) : (
          <>
            <Table label="未渡しの仕訳">
              <TableHead {...pendingColumns}>
                <Th>日付</Th>
                <Th>内容</Th>
                <Th align="right">金額（円）</Th>
              </TableHead>
              {entries.map((entry) => (
                <TableRow key={entry.id} {...pendingColumns}>
                  <Td sm="full" className="num text-muted">
                    {formatDate(entry.date)}
                  </Td>
                  <Td className="break-words">
                    {!viewer && entry.href ? (
                      <Link href={entry.href} className="underline underline-offset-4">
                        {entry.description}
                      </Link>
                    ) : (
                      entry.description
                    )}
                  </Td>
                  <Td align="right" className="break-all" label="円">
                    {formatAmountDisplay(entry.amount)}
                  </Td>
                </TableRow>
              ))}
            </Table>
            <Pagination
              page={page}
              pageCount={pageCount}
              total={total}
              href={(n) => "/export?page=" + n}
            />
          </>
        )}
      </section>
      {history.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 font-bold">書き出しの履歴</h2>
          <Table label="書き出しの履歴" minWidth={780}>
            <TableHead {...historyColumns}>
              <Th>回</Th>
              <Th>日時</Th>
              <Th>形式</Th>
              <Th align="right">件数</Th>
              <Th>実行者</Th>
              <Th>操作</Th>
            </TableHead>
            {history.map((item) => (
              <TableRow key={item.id} {...historyColumns} muted={!!item.cancelledAt}>
                <Td>
                  第 {item.no} 回
                  {item.cancelledAt && <span className="block text-xs">取消済み</span>}
                </Td>
                <Td className="num text-[13px]">{formatDateTime(item.createdAt)}</Td>
                <Td>{item.format === "freee" ? "freee" : "弥生"}</Td>
                <Td align="right">{item.count} 件</Td>
                <Td sm="full" className="break-all text-[13px]">
                  {displayActor(item.actor)}
                </Td>
                <Td sm="full">
                  {writable && (
                    <HistoryActions
                      id={item.id}
                      no={item.no}
                      count={item.count}
                      cancellable={latest?.id === item.id}
                    />
                  )}
                </Td>
              </TableRow>
            ))}
          </Table>
        </section>
      )}
      {writable && accounts.length > 0 && <AccountNames accounts={accounts} />}
    </>
  );
}
