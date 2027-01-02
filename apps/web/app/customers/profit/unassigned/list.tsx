"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { DocumentDeal, searchDealTargets } from "@niho-finance/db";
import { entryNo, formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { Button, ButtonLink } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { DealOptions } from "@/components/deal-options";
import { PurchaseField } from "@/components/entry-deal";
import { CustomerSheet } from "../../fields";
import { attachAction } from "../actions";

type Row = Awaited<ReturnType<typeof searchDealTargets>>["rows"][number];
const columns = "3rem 7rem 6rem minmax(0,2fr) minmax(0,1fr) 8rem";
function href(row: Row) {
  const path = { journal: "/entries/", invoice: "/invoices/", recurring: "/invoices/recurring/" };
  return path[row.kind] + row.id;
}
function amount(row: Row) {
  return row.kind === "recurring" ? "—" : yen(row.basis) + " 円";
}
function title(row: Row) {
  return (
    <Link
      className="inline-flex min-h-11 items-center break-words underline underline-offset-4"
      href={href(row)}
    >
      {row.title} {row.kind === "journal" ? entryNo(Number(row.number)) : row.number}
    </Link>
  );
}
export function UnassignedList({
  rows,
  deal,
  filter,
  next,
}: {
  rows: Row[];
  deal: DocumentDeal;
  filter: { side: "sales" | "cost"; from: string; to: string; q: string; includeOther: boolean };
  next: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [side, setSide] = useState(filter.side);
  const [selected, setSelected] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [dealId, setDealId] = useState("");
  const visible = rows.filter((r) => !hidden.includes(r.id));
  const chosen = visible.filter((r) => selected.includes(r.id));
  const total = chosen.reduce((sum, r) => sum + r.basis, 0n);
  const all = visible.length > 0 && chosen.length === visible.length;
  function close() {
    setOpen(false);
    setDealId("");
  }
  function checkbox(row?: Row) {
    return (
      <input
        type="checkbox"
        className="size-6 accent-primary"
        aria-label={row ? row.title + "を選択" : "表示中の全部を選択"}
        checked={row ? selected.includes(row.id) : all}
        onChange={(e) => {
          const checked = e.currentTarget.checked;
          if (!row) setSelected(checked ? visible.map((r) => r.id) : []);
          else
            setSelected(checked ? [...selected, row.id] : selected.filter((id) => id !== row.id));
        }}
      />
    );
  }
  return (
    <>
      <PageHeader title="案件なしの記録" back={{ href: "/customers/profit", label: "粗利" }} />
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        <FormField label="区分" htmlFor="side">
          <Select
            id="side"
            name="side"
            value={side}
            onChange={(e) => setSide(e.target.value === "cost" ? "cost" : "sales")}
          >
            <option value="sales">売上</option>
            <option value="cost">原価</option>
          </Select>
        </FormField>
        <FormField label="開始日" htmlFor="from">
          <Input id="from" type="date" name="from" defaultValue={filter.from} required />
        </FormField>
        <FormField label="終了日" htmlFor="to">
          <Input id="to" type="date" name="to" defaultValue={filter.to} required />
        </FormField>
        <FormField label="件名・番号・取引先・摘要" htmlFor="q">
          <Input id="q" name="q" maxLength={100} defaultValue={filter.q} />
        </FormField>
        {side === "cost" && (
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              name="includeOther"
              value="1"
              defaultChecked={filter.includeOther}
            />
            外注費・仕入のほかの費用も含める
          </label>
        )}
        <Button type="submit">絞り込む</Button>
      </form>
      {visible.length > 0 ? (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <label className="flex min-h-11 items-center gap-2 md:hidden">{checkbox()}全部</label>
            <span className="num">
              {chosen.length} 件・{yen(total)} 円
            </span>
            <Button variant="primary" disabled={!chosen.length} onClick={() => setOpen(true)}>
              案件を付ける
            </Button>
          </div>
          <Table label="案件なしの記録" className="max-md:hidden">
            <TableHead columns={columns}>
              <Th>{checkbox()}</Th>
              <Th>日付</Th>
              <Th>種類</Th>
              <Th>件名</Th>
              <Th>取引先</Th>
              <Th align="right">金額</Th>
            </TableHead>
            {visible.map((row) => (
              <TableRow columns={columns} key={row.id}>
                <span role="cell">{checkbox(row)}</span>
                <span role="cell">{formatDate(row.date)}</span>
                <span role="cell">{row.label}</span>
                <span role="cell" className="min-w-0 break-words">
                  {title(row)}
                </span>
                <span role="cell" className="break-words">
                  {row.party?.name ?? "—"}
                </span>
                <span role="cell" className="num text-right">
                  {amount(row)}
                </span>
              </TableRow>
            ))}
          </Table>
          <div className="grid gap-3 md:hidden">
            {visible.map((row) => (
              <div
                key={row.id}
                className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 rounded-card border border-border bg-surface p-3"
              >
                {checkbox(row)}
                <div className="min-w-0 break-words">
                  <p>
                    {formatDate(row.date)} {row.label}
                  </p>
                  {title(row)}
                  <p>{row.party?.name ?? "—"}</p>
                  <p className="num text-right">{amount(row)}</p>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <EmptyState
          title={
            "案件の付いていない" + (filter.side === "sales" ? "売上" : "原価") + "はありません"
          }
        />
      )}
      {next && (
        <ButtonLink className="mt-3" href={next}>
          次の 50 件
        </ButtonLink>
      )}
      {open && (
        <CustomerSheet
          title="案件を付ける"
          label="付ける"
          close={close}
          save={attachAction}
          onSuccess={() => {
            const selectedDeal = deal.options.find((d) => d.id === dealId);
            toast(chosen.length + " 件を「" + selectedDeal?.title + "」に付けました");
            setHidden([...hidden, ...selected]);
            setSelected([]);
            close();
            router.refresh();
            return false;
          }}
        >
          <FormField label="案件" htmlFor="dealId" required>
            <Select
              id="dealId"
              name="dealId"
              required
              value={dealId}
              onChange={(e) => setDealId(e.currentTarget.value)}
            >
              <option value="">選んでください</option>
              <DealOptions options={deal.options} partnerId={null} />
            </Select>
          </FormField>
          {chosen.map((row) => (
            <div key={row.id}>
              <input type="hidden" name="target" value={row.id} />
              <input type="hidden" name={"kind:" + row.id} value={row.kind} />
              <p>
                {row.title} {row.party?.name} {amount(row)}
              </p>
              {row.receivedBill && (
                <PurchaseField
                  deal={deal}
                  partnerId={row.party?.id ?? null}
                  dealId={dealId}
                  name={"purchase:" + row.id}
                />
              )}
            </div>
          ))}
        </CustomerSheet>
      )}
    </>
  );
}
