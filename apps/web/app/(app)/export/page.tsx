import { loadJournalExports } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { Pagination } from "@/components/ui/pagination";
import { currentUser, payrollVisibility } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { displayActor, formatDateTime } from "@/lib/format";
import { ExportControls, HistoryActions, AccountNames } from "./controls";

export const metadata = { title: "仕訳の書き出し" };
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
        <ExportControls
          format={history[0]?.format ?? "freee"}
          entries={entries}
          viewer={viewer}
          writable={writable}
          denied={!viewer && !canExport}
        />
        {total === 0 ? (
          <EmptyState title="未渡しの仕訳はありません" />
        ) : (
          <>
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
