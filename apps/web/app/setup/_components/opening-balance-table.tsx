"use client";

import type { OpeningBalanceLine, OpeningBalanceView } from "@niho-finance/db";
import {
  abs,
  ACCOUNT_KIND_LABELS,
  formatYen,
  normalSide,
  parseYenInput,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { saveOpeningBalanceAction } from "@/app/(app)/settings/actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Select, Textarea } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Table, TableHead, TableRow, Th, Td } from "@/components/ui/table";
import { formatDate } from "@/lib/format";

type Row = {
  key: number;
  accountId: string;
  subAccountId: string;
  partnerId: string;
  amount: string;
  extra: boolean;
};
const groups = ["asset", "liability", "equity"] as const;
const columns = {
  columns: "minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) 150px 68px",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};

function initialRows(view: OpeningBalanceView) {
  const rows: Row[] = [];
  for (const account of view.accounts) {
    const lines = view.lines.filter((line) => line.accountId === account.id);
    if (!account.isActive && !lines.length) continue;
    const wallets = view.wallets.filter((wallet) => wallet.accountId === account.id);
    const defaults = wallets.length ? wallets : [{ subAccountId: null, openingBalance: null }];
    for (const wallet of defaults) {
      if (lines.some((line) => line.subAccountId === wallet.subAccountId && !line.partnerId))
        continue;
      rows.push({
        key: rows.length,
        accountId: account.id,
        subAccountId: wallet.subAccountId ?? "",
        partnerId: "",
        amount:
          view.entryId || wallet.openingBalance === null ? "" : formatYen(wallet.openingBalance),
        extra: false,
      });
    }
    for (const line of lines) {
      const amount = line.side === normalSide(account.kind) ? line.amount : -line.amount;
      rows.push({
        key: rows.length,
        accountId: account.id,
        subAccountId: line.subAccountId ?? "",
        partnerId: line.partnerId ?? "",
        amount: formatYen(amount),
        extra:
          !!line.partnerId || !defaults.some((wallet) => wallet.subAccountId === line.subAccountId),
      });
    }
  }
  return rows;
}

function calculate(view: OpeningBalanceView, rows: Row[]) {
  const lines: OpeningBalanceLine[] = [];
  let debit = 0n;
  let credit = 0n;
  let valid = true;
  for (const row of rows) {
    const amount = row.amount.trim() ? parseYenInput(row.amount, { allowNegative: true }) : 0n;
    const account = view.accounts.find((item) => item.id === row.accountId);
    if (amount === null || !account) {
      valid = false;
      continue;
    }
    if (amount === 0n) continue;
    const normal = normalSide(account.kind);
    const side = amount > 0n ? normal : normal === "debit" ? "credit" : "debit";
    const value = abs(amount);
    if (side === "debit") debit += value;
    else credit += value;
    lines.push({
      accountId: row.accountId,
      subAccountId: row.subAccountId || null,
      partnerId: row.partnerId || null,
      side,
      amount: value,
    });
  }
  return { lines, debit, credit, valid };
}

export function OpeningBalanceTable({
  view,
  readOnly = false,
}: {
  view: OpeningBalanceView;
  readOnly?: boolean;
}) {
  return <BalanceForm key={view.entryId ?? view.startDate} view={view} readOnly={readOnly} />;
}

function BalanceForm({ view, readOnly }: { view: OpeningBalanceView; readOnly: boolean }) {
  const router = useRouter();
  const id = useId();
  const [rows, setRows] = useState(() => initialRows(view));
  const [editing, setEditing] = useState(!view.entryId);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const locked = readOnly || !!view.blockedReason;
  const editable = editing && !locked;
  const { lines, debit, credit, valid } = calculate(view, rows);
  const difference = abs(debit - credit);
  const label = view.entryId ? "開始残高を訂正" : "開始残高を登録";
  const accounts = view.accounts.filter((a) => a.isActive);
  function update(key: number, patch: Partial<Row>) {
    setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    setError("");
  }
  function save() {
    startTransition(async () => {
      const result = await saveOpeningBalanceAction(
        lines,
        view.entryId
          ? { entryId: view.entryId, reason }
          : { no: view.no, startDate: view.startDate },
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setConfirming(false);
      setEditing(false);
      setError("");
      router.refresh();
    });
  }
  return (
    <div className="grid gap-4">
      <p className="font-bold">
        第 {view.no} 期 · {formatDate(view.startDate)}
      </p>
      {editable && <p className="text-sm text-muted">反対の残高はマイナスで入力します</p>}
      {groups.map((kind) => {
        const group = rows.filter(
          (row) => view.accounts.find((a) => a.id === row.accountId)?.kind === kind,
        );
        if (!group.length) return null;
        return (
          <section key={kind} className="grid gap-2">
            <h2 className="font-bold">{ACCOUNT_KIND_LABELS[kind]}</h2>
            <Table label={ACCOUNT_KIND_LABELS[kind]}>
              <TableHead {...columns}>
                <Th>勘定科目</Th>
                <Th sm="hide">補助科目</Th>
                <Th sm="hide">取引先</Th>
                <Th align="right">金額（円）</Th>
                <Th sm="hide">操作</Th>
              </TableHead>
              {group.map((row) => {
                const account = view.accounts.find((a) => a.id === row.accountId)!;
                const subs = view.subs.filter((s) => s.accountId === row.accountId && s.isActive);
                const sub = view.subs.find((s) => s.id === row.subAccountId);
                const partner = view.partners.find((p) => p.id === row.partnerId);
                const name = [account.name, sub?.name, partner?.name].filter(Boolean).join(" / ");
                const extra = editable && row.extra;
                return (
                  <TableRow key={row.key} {...columns} className="py-1">
                    <Td>
                      {extra ? (
                        <Select
                          aria-label="勘定科目"
                          value={row.accountId}
                          onChange={(e) =>
                            update(row.key, { accountId: e.currentTarget.value, subAccountId: "" })
                          }
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <>
                          {account.name}
                          <span className="block text-xs text-muted md:hidden">
                            {[sub?.name, partner?.name].filter(Boolean).join(" / ")}
                          </span>
                        </>
                      )}
                    </Td>
                    <Td sm={extra ? undefined : "hide"}>
                      {extra ? (
                        <Select
                          aria-label="補助科目"
                          value={row.subAccountId}
                          onChange={(e) => update(row.key, { subAccountId: e.currentTarget.value })}
                        >
                          <option value="">補助科目なし</option>
                          {subs.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        sub?.name
                      )}
                    </Td>
                    <Td sm={extra ? undefined : "hide"}>
                      {extra ? (
                        <Select
                          aria-label="取引先"
                          value={row.partnerId}
                          onChange={(e) => update(row.key, { partnerId: e.currentTarget.value })}
                        >
                          <option value="">取引先なし</option>
                          {view.partners
                            .filter((p) => p.isActive)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                        </Select>
                      ) : (
                        partner?.name
                      )}
                    </Td>
                    <Td align="right">
                      {editable ? (
                        <MoneyInput
                          variant="cell"
                          aria-label={name + "の金額"}
                          allowNegative
                          value={row.amount}
                          onValueChange={(amount) => update(row.key, { amount })}
                        />
                      ) : (
                        row.amount
                      )}
                    </Td>
                    <Td sm={extra ? undefined : "hide"}>
                      {extra && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setRows(rows.filter((r) => r.key !== row.key))}
                        >
                          行を外す
                        </Button>
                      )}
                    </Td>
                  </TableRow>
                );
              })}
            </Table>
          </section>
        );
      })}
      {editable && accounts[0] && (
        <div>
          <Button
            variant="secondary"
            onClick={() =>
              setRows([
                ...rows,
                {
                  key: Math.max(-1, ...rows.map((r) => r.key)) + 1,
                  accountId: accounts[0]!.id,
                  subAccountId: "",
                  partnerId: "",
                  amount: "",
                  extra: true,
                },
              ])
            }
          >
            行を足す
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-4 font-bold num" aria-live="polite">
        <span>借方合計 {formatYen(debit)} 円</span>
        <span>貸方合計 {formatYen(credit)} 円</span>
        <span className={difference ? "text-danger" : ""}>差額 {formatYen(difference)} 円</span>
      </div>
      {view.blockedReason && <p className="text-muted">{view.blockedReason}</p>}
      {!valid && (
        <p role="alert" className="text-danger">
          金額は整数で入力してください
        </p>
      )}
      {editable && view.entryId && (
        <FormField label="訂正の理由" htmlFor={id} required>
          <Textarea id={id} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
        </FormField>
      )}
      {!locked && (
        <div className="flex justify-end gap-2">
          {editable && view.entryId && (
            <Button
              variant="ghost"
              onClick={() => {
                setEditing(false);
                setReason("");
                setRows(initialRows(view));
              }}
            >
              キャンセル
            </Button>
          )}
          <Button
            variant="primary"
            disabled={
              pending ||
              (editable &&
                (!valid ||
                  difference !== 0n ||
                  !lines.length ||
                  (!!view.entryId && !reason.trim())))
            }
            onClick={() => {
              if (editable) {
                setError("");
                setConfirming(true);
              } else setEditing(true);
            }}
          >
            {label}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        title={label}
        confirmLabel={label}
        pending={pending}
        onConfirm={save}
        onCancel={() => setConfirming(false)}
        error={error}
      >
        <p>
          第 {view.no} 期 · {formatDate(view.startDate)} · {lines.length} 行
        </p>
        <p>借方・貸方 各 {formatYen(debit)} 円</p>
        {view.entryId && <p>反対仕訳と新しい仕訳を登録します。{reason}</p>}
      </ConfirmDialog>
    </div>
  );
}
