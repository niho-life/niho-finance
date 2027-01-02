import { EraseButton } from "../erase";
import Link from "next/link";
import { MoreMenu } from "@/components/ui/more-menu";
import { CustomerEditor } from "../customer-editor";
import { listCustomers, listDeletedCustomers, customerImportName } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { formatDate, formatDateTime } from "@/lib/format";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { FormField, Input } from "@/components/ui/form";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { customerData } from "../data";
import { CustomerHeader } from "../header";
import { HandlerField, Options, Restore } from "../fields";
import { restoreCustomerAction } from "../actions";
import {
  customerUrl,
  day,
  dueColor,
  handlerName,
  MENU_ITEM,
  pageNumber,
  totals,
  type Query,
} from "../view";

export const metadata = { title: "顧客" };
export default async function CustomersPage({ searchParams }: Query) {
  await requirePageRole("customers");
  const { prisma, context } = await customerData();
  const query = await searchParams;
  const q = query.q?.trim() ?? "";
  const assigneeId = q ? "" : (query.assigneeId ?? "");
  const kind = query.kind === "company" || query.kind === "person" ? query.kind : undefined;
  const deleted = context.owner && query.deleted === "yes";
  const importId = query.import;
  const [list, removed, batch] = await Promise.all([
    listCustomers(prisma, { q, assigneeId, kind, importId, page: pageNumber(query.page) }),
    context.owner && !importId ? listDeletedCustomers(prisma) : [],
    importId
      ? prisma.customerImport.findUnique({ where: { id: importId }, select: { fileName: true } })
      : null,
  ]);
  const columns = {
    columns: "minmax(0,2fr) minmax(0,1fr) minmax(0,1.4fr) minmax(0,1fr) minmax(0,1.5fr)",
    mobileColumns: "minmax(0,3fr) minmax(0,2fr)",
  };
  const url = (page: number, showDeleted = deleted) =>
    customerUrl("/customers/list", {
      q,
      assigneeId,
      kind,
      page,
      import: importId,
      deleted: showDeleted ? "yes" : undefined,
    });
  return (
    <>
      <CustomerHeader
        current="list"
        context={context}
        actions={
          <>
            <CustomerEditor context={context} />
            <MoreMenu>
              <Link href="/customers/import" className={MENU_ITEM}>
                顧客を取り込む
              </Link>
              <Link href="/customers/duplicates" className={MENU_ITEM}>
                重複の候補
              </Link>
              {context.owner &&
                [
                  ["customers", "顧客"],
                  ["records", "対応の記録"],
                  ["deals", "案件"],
                ].map(([key, label]) => (
                  <a key={key} href={"/customers/export?kind=" + key} className={MENU_ITEM}>
                    {label}を書き出す
                  </a>
                ))}
            </MoreMenu>
          </>
        }
      />
      <form
        key={customerUrl("", { q, assigneeId, kind })}
        method="get"
        className="mb-4 flex flex-wrap items-end gap-3"
      >
        {importId && (
          <>
            <input type="hidden" name="import" value={importId} />
            <ButtonLink size="sm" href={customerUrl("/customers/list", { q, assigneeId, kind })}>
              {customerImportName(batch?.fileName ?? null)} ×
            </ButtonLink>
          </>
        )}
        <FormField label="検索" htmlFor="search">
          <Input type="search" id="search" name="q" defaultValue={q} />
        </FormField>
        <HandlerField context={context} filter={assigneeId} />
        <FormField label="区分" htmlFor="kind">
          <AutoSubmitSelect id="kind" name="kind" defaultValue={kind ?? ""}>
            <option value="">すべて</option>
            <Options labels={context.kinds} />
          </AutoSubmitSelect>
        </FormField>
        <Button type="submit" size="sm">
          検索
        </Button>
      </form>
      {list.total === 0 ? (
        <EmptyState
          title={
            q || assigneeId || kind || importId
              ? "条件に合う顧客はいません"
              : "顧客はまだ登録されていません"
          }
          action={
            q || assigneeId || kind || importId ? (
              <ButtonLink size="sm" href="/customers/list">
                絞り込みを外す
              </ButtonLink>
            ) : (
              <ButtonLink size="sm" href="/customers/import">
                顧客を取り込む
              </ButtonLink>
            )
          }
        />
      ) : (
        <>
          <Table label="顧客">
            <TableHead {...columns}>
              <Th>名前</Th>
              <Th>担当</Th>
              <Th>最後の対応</Th>
              <Th>次の予定</Th>
              <Th>進行中の案件</Th>
            </TableHead>
            {list.rows.map((row) => (
              <TableRow key={row.id} {...columns} className="whitespace-normal">
                <Td sm="full">
                  <Link
                    className="flex min-h-11 items-center font-bold hover:text-primary-ink"
                    href={"/customers/" + row.id}
                  >
                    {row.name}
                  </Link>
                </Td>
                <Td label="担当" sm="hide">
                  {handlerName(row.assignee)}
                </Td>
                <Td label="最後の対応">
                  {row.lastRecord
                    ? formatDateTime(row.lastRecord.occurredAt).slice(0, 10) +
                      " " +
                      context.records[row.lastRecord.kind]
                    : "—"}
                </Td>
                <Td
                  label="次の予定"
                  className={dueColor(day(row.nextTask?.dueOn ?? null), context.today)}
                >
                  {formatDate(day(row.nextTask?.dueOn ?? null))}
                </Td>
                <Td label="進行中の案件" sm="hide">
                  {row.count ? totals(row) : "—"}
                </Td>
              </TableRow>
            ))}
          </Table>
          <Pagination
            total={list.total}
            page={list.page}
            pageCount={Math.ceil(list.total / 50)}
            href={url}
          />
        </>
      )}
      {removed.length > 0 && (
        <ButtonLink className="mt-3" size="sm" variant="ghost" href={url(list.page, !deleted)}>
          {deleted ? "削除済みを隠す" : "削除済み"}
        </ButtonLink>
      )}
      {deleted && (
        <section className="mt-3">
          <h2 className="font-bold">削除済み</h2>
          {removed.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2"
            >
              {row.name}
              <EraseButton id={row.id} />
              <Restore row={row} restore={restoreCustomerAction} />
            </div>
          ))}
        </section>
      )}
    </>
  );
}
