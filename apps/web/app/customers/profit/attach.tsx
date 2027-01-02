"use client";
import { useEffect, useState } from "react";
import type { DealProfitDetail, searchDealTargets } from "@niho-finance/db";
import { formatDate, formatAmountDisplay as yen } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { CustomerSheet } from "../fields";
import { Meta } from "./numbers";
import { attachAction, searchDealTargetsAction } from "./actions";

type Row = Awaited<ReturnType<typeof searchDealTargets>>["rows"][number];
export function Attach({
  result,
  cost,
  replacement,
  onClose,
}: {
  result: DealProfitDetail;
  cost: boolean;
  replacement?: boolean;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(!!onClose);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Row[]>([]);
  const [candidates, setCandidates] = useState<Row[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const label = replacement ? "代わりの取引を付ける" : "登録済みから選ぶ";
  const dealId = result.deal.id;
  function startSearch() {
    setLoading(true);
    setError("");
    setCandidates([]);
    setMore(false);
  }
  useEffect(() => {
    if (!open) return;
    let current = true;
    const timer = setTimeout(
      () => {
        void searchDealTargetsAction(dealId, {
          side: cost ? "cost" : "sales",
          from,
          to,
          q,
          replacement: !!replacement,
        })
          .then((response) => {
            if (!current) return;
            if (response.ok) {
              setCandidates(response.data.rows);
              setMore(response.data.more);
            } else setError(response.error);
          })
          .catch(() => {
            if (current) setError("検索できませんでした。条件を変えてもう一度お試しください");
          })
          .finally(() => {
            if (current) setLoading(false);
          });
      },
      q ? 250 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, dealId, cost, from, to, q, replacement]);
  const visible = [
    ...selected.filter((s) => !candidates.some((r) => r.id === s.id)),
    ...candidates,
  ];
  const orders = result.rows.filter(
    (r) => r.label === "発注書" && r.remaining > 0n && r.status === "送付済み",
  );
  function close() {
    onClose?.();
    setOpen(false);
    setSelected([]);
    setFrom("");
    setTo("");
    setCandidates([]);
    setMore(false);
    setError("");
    setQ("");
  }
  return (
    <>
      {!onClose && (
        <Button
          className="min-h-11"
          onClick={() => {
            startSearch();
            setOpen(true);
          }}
        >
          {label}
        </Button>
      )}
      {open && (
        <CustomerSheet title={label} close={close} save={attachAction} label="付ける" wide>
          <input type="hidden" name="dealId" value={result.deal.id} />
          <div className="grid gap-2 min-[390px]:grid-cols-2">
            <FormField label="開始日" htmlFor="from">
              <Input
                id="from"
                type="date"
                value={from}
                onChange={(e) => {
                  startSearch();
                  setFrom(e.target.value);
                }}
              />
            </FormField>
            <FormField label="終了日" htmlFor="to">
              <Input
                id="to"
                type="date"
                value={to}
                onChange={(e) => {
                  startSearch();
                  setTo(e.target.value);
                }}
              />
            </FormField>
            <FormField label="取引先・内容・番号" htmlFor="q" className="min-[390px]:col-span-2">
              <Input
                id="q"
                value={q}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                onChange={(e) => {
                  startSearch();
                  setQ(e.target.value);
                }}
              />
            </FormField>
          </div>
          {cost && <p className="text-sm text-muted">費用になった分だけ数えます</p>}
          <p className="font-bold">
            {selected.length} 件・{result.exempt ? "税込" : "税抜"}{" "}
            {yen(selected.reduce((n, r) => n + r.basis, 0n))} 円
          </p>
          {loading && <p role="status">読み込み中…</p>}
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          {more && <p>新しい 50 件を表示しています。条件を絞ってください</p>}
          {!loading && !error && !candidates.length && <p>付けられる記録がありません</p>}
          {visible.map((row) => {
            const chosen = selected.some((r) => r.id === row.id);
            const same = orders.find((o) => row.party && o.party?.id === row.party.id);
            return (
              <div key={row.id} className="border-b border-border py-2">
                <input type="hidden" name={"kind:" + row.id} value={row.kind} />
                <label className="flex min-h-11 items-center gap-3">
                  <input
                    type="checkbox"
                    name="target"
                    value={row.id}
                    checked={selected.some((s) => s.id === row.id)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, row]
                          : selected.filter((s) => s.id !== row.id),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="font-bold">{row.title}</span>
                    <Meta
                      items={[
                        formatDate(row.date),
                        row.label,
                        row.number,
                        row.status,
                        row.party?.name,
                      ]}
                    />
                  </span>
                  <span className="num min-w-0 max-w-[45%]">
                    {row.kind === "recurring" ? "—" : yen(row.basis)}
                  </span>
                </label>
                {chosen && cost && row.kind === "journal" && orders.length > 0 && (
                  <FormField label="発注書" htmlFor={"purchase:" + row.id}>
                    <Select
                      id={"purchase:" + row.id}
                      name={"purchase:" + row.id}
                      defaultValue={same?.id ?? ""}
                    >
                      <option value="">指定なし</option>
                      {orders.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.title} {o.party?.name} 残り {yen(o.remaining)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                )}
              </div>
            );
          })}
        </CustomerSheet>
      )}
    </>
  );
}
