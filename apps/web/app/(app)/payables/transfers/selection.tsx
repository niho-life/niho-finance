"use client";

import type { loadTransferOptions, TransferBatchInput } from "@niho-finance/db";
import type { ZenginTransferKind } from "@niho-finance/importers";
import { usePathname, useSearchParams } from "next/navigation";
import Link from "next/link";
import { createContext, useContext, useId, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { transferGroups } from "../_lib/transfer-groups";
import { createTransferBatchAction } from "./actions";

export type TransferOptions = Awaited<ReturnType<typeof loadTransferOptions>>;
type TransferRow = TransferOptions["rows"][number];
const fileHref = (id: string) => `/payables/transfers/${id}/file`;

const Selection = createContext<{
  options: Map<string, TransferRow>;
  chosen: Set<string>;
  change: (refs: string[], selected: boolean) => void;
} | null>(null);

export function TransferToggle({
  refs,
  label,
  part,
}: {
  refs: string[];
  label: string;
  part?: "pick" | "status";
}) {
  const context = useContext(Selection);
  const hint = useId();
  const path = usePathname();
  const search = useSearchParams();
  if (!context || !refs.length) return null;
  const { options, chosen, change } = context;
  const items = refs.map((ref) => options.get(ref)).filter((row) => row !== undefined);
  const unavailable = items.find((row) => row.problem);
  const previous = items.find((row) => row.previous)?.previous;
  const params = new URLSearchParams(search);
  params.delete("selectedTransfer");
  for (const ref of chosen) params.append("selectedTransfer", ref);
  const back = `${path}?${params}`;
  const disabled = items.length !== refs.length || Boolean(unavailable);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
      {part !== "status" ? (
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-primary"
          checked={!disabled && refs.every((ref) => chosen.has(ref))}
          disabled={disabled}
          aria-label={`${label} を振込に含める`}
          aria-describedby={!part && (disabled || previous) ? hint : undefined}
          aria-description={disabled ? (unavailable?.problem ?? "振込できません") : undefined}
          onChange={(event) => change(refs, event.currentTarget.checked)}
        />
      ) : null}
      {part === "pick" ? null : disabled ? (
        <span id={hint} className="min-w-0 text-muted">
          {unavailable?.settingsHref && unavailable.problem === "振込先を登録" ? (
            <Link
              className="inline-flex min-h-6 items-center break-words underline"
              href={unavailable.settingsHref.replace("#", `?from=${encodeURIComponent(back)}#`)}
            >
              振込先を登録
            </Link>
          ) : unavailable?.settingsHref &&
            !unavailable.settingsHref.startsWith("/settings/partners/") ? (
            <Link className="break-words underline" href={unavailable.settingsHref}>
              {unavailable.problem}
            </Link>
          ) : (
            (unavailable?.problem ?? "振込できません")
          )}
        </span>
      ) : previous ? (
        <a
          id={hint}
          className="min-w-0 break-words underline underline-offset-2"
          href={fileHref(previous.id)}
        >
          振込ファイル作成済み · {formatDate(previous.date)} 指定
        </a>
      ) : part === "status" ? (
        <span className="text-muted">振込先あり</span>
      ) : null}
    </div>
  );
}

export function TransferSelectAll({ compact = false }: { compact?: boolean } = {}) {
  const selection = useContext(Selection);
  if (!selection) return null;
  const { options, chosen, change } = selection;
  const eligible = [...options.values()].filter((row) => !row.problem).map(({ ref }) => ref);
  return (
    <Checkbox
      label={compact ? <span className="sr-only">すべて選ぶ</span> : "すべて選ぶ"}
      disabled={!eligible.length}
      checked={eligible.length > 0 && eligible.every((ref) => chosen.has(ref))}
      onChange={(event) => change(eligible, event.currentTarget.checked)}
    />
  );
}

export function TransferSelection({
  kind,
  runId,
  options,
  children,
  selectAllInTable = false,
}: {
  kind: ZenginTransferKind;
  runId?: string;
  options: TransferOptions;
  children: ReactNode;
  selectAllInTable?: boolean;
}) {
  const toast = useToast();
  const search = useSearchParams();
  const [chosen, setChosen] = useState(() => new Set(search.getAll("selectedTransfer")));
  const [requestKey, setRequestKey] = useState("");
  const rows = new Map(options.rows.map((row) => [row.ref, row]));
  const selected = options.rows.filter((row) => chosen.has(row.ref) && !row.problem);
  const amount = selected.reduce((sum, row) => sum + row.amount, 0n);
  function change(refs: string[], selected: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      for (const ref of refs)
        if (selected) next.add(ref);
        else next.delete(ref);
      return next;
    });
  }
  return (
    <Selection.Provider value={{ options: rows, chosen, change }}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-y border-border py-2">
        <span className="text-sm">
          <b>{selected.length} 件を選択中</b>{" "}
          <span className="text-muted">· 合計 {formatYenDisplay(amount)} 円</span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={!selected.length}
            onClick={() => setChosen(new Set())}
          >
            選択を外す
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={!selected.length || !options.wallets.length}
            onClick={() => setRequestKey(crypto.randomUUID())}
          >
            振込ファイルを作成
          </Button>
        </div>
      </div>
      <div className={selectAllInTable ? "mb-2 md:hidden" : "mb-2"}>
        <TransferSelectAll />
      </div>
      {children}
      {requestKey ? (
        <TransferSheet
          key={requestKey}
          kind={kind}
          runId={runId}
          rows={selected}
          options={options}
          total={amount}
          requestKey={requestKey}
          close={() => setRequestKey("")}
          saved={(id) => {
            setRequestKey("");
            setChosen(new Set());
            toast("振込ファイルを作成しました");
            window.location.assign(fileHref(id));
          }}
        />
      ) : null}
    </Selection.Provider>
  );
}

function TransferSheet({
  kind,
  runId,
  rows,
  options,
  total,
  requestKey,
  close,
  saved,
}: {
  kind: ZenginTransferKind;
  runId?: string;
  rows: TransferRow[];
  options: TransferOptions;
  total: bigint;
  requestKey: string;
  close: () => void;
  saved: (id: string) => void;
}) {
  const id = useId();
  const [date, setDate] = useState<string>(rows.map(({ dueOn }) => dueOn).sort()[0] ?? "");
  const [walletId, setWalletId] = useState(options.walletId);
  const [editSender, setEditSender] = useState(false);
  const [combine, setCombine] = useState(true);
  const groups = transferGroups(rows, combine);
  const canCombine =
    kind === "general" && transferGroups(rows, true).length < transferGroups(rows, false).length;
  const [repeat, setRepeat] = useState(false);
  const [message, setMessage] = useState("");
  const [repeatError, setRepeatError] = useState(false);
  const [pending, startTransition] = useTransition();
  const needsSender =
    editSender || !options.wallets.find((wallet) => wallet.id === walletId)?.hasSender;
  const late = rows.filter((row) => row.dueOn < date).length;
  const already = rows.filter((row) => row.previous).length;
  const visibleRepeat = already > 0 || repeatError;
  const formId = `${id}-export`;
  return (
    <Sheet
      open
      onClose={close}
      title={
        <>
          振込ファイルを作成
          <InfoButton label="振込ファイルの作成">
            ファイルを銀行に取り込み、振込後に出金明細と照合して支払を記録します。
          </InfoButton>
        </>
      }
      description={`${kind === "general" ? "総合振込" : kind === "bonus" ? "賞与振込" : "給与振込"} · ${rows.length} 件 · ${formatYenDisplay(total)} 円`}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={close}>
            閉じる
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={pending || !rows.length || (visibleRepeat && !repeat)}
          >
            振込ファイルを作成
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const value = (key: string) => {
            const item = form.get(key);
            return typeof item === "string" ? item : "";
          };
          const sender = needsSender
            ? {
                clientCode: value("clientCode"),
                bankCode: value("bankCode"),
                branchCode: value("branchCode"),
                accountType:
                  value("accountType") === "checking"
                    ? ("checking" as const)
                    : ("ordinary" as const),
                accountNumber: value("accountNumber"),
                holderKana: value("holderKana"),
              }
            : undefined;
          const data: TransferBatchInput = {
            kind,
            runId,
            requestKey,
            refs: rows.map(({ ref }) => ref),
            walletId,
            transferDate: date,
            expectedTotal: String(total),
            repeat,
            combine,
            expectedCount: groups.length,
            sender,
          };
          startTransition(async () => {
            const result = await createTransferBatchAction(data);
            if (result.ok) saved(result.data);
            else {
              setMessage(result.error);
              if (result.fieldErrors.repeat) setRepeatError(true);
            }
          });
        }}
      >
        {canCombine && (
          <Checkbox
            role="switch"
            label="同じ振込先をまとめる"
            checked={combine}
            onChange={(event) => setCombine(event.currentTarget.checked)}
          />
        )}
        {kind === "general" && (
          <div className="grid gap-2 text-sm">
            <b>
              {rows.length} 件の支払 → {groups.length} 件の振込 · {formatYenDisplay(total)} 円
            </b>
            {groups
              .filter((group) => group.length > 1)
              .map((group) => (
                <details key={group[0]!.ref} className="break-words">
                  <summary className="cursor-pointer">
                    {group[0]!.label} · {group.length} 件 ·{" "}
                    {formatYenDisplay(group.reduce((sum, row) => sum + row.amount, 0n))} 円
                  </summary>
                  {group.map((row) => (
                    <p key={row.ref}>
                      {row.label} {row.title} · {formatDate(row.dueOn)} ·{" "}
                      {formatYenDisplay(row.amount)} 円
                    </p>
                  ))}
                </details>
              ))}
          </div>
        )}
        <FormField label="振込元" htmlFor={`${id}-wallet`} required>
          <Select
            id={`${id}-wallet`}
            required
            value={walletId}
            onChange={(event) => {
              setWalletId(event.currentTarget.value);
              setEditSender(false);
            }}
          >
            <option value="">選んでください</option>
            {options.wallets.map((wallet) => (
              <option key={wallet.id} value={wallet.id}>
                {wallet.name}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="振込指定日" htmlFor={`${id}-date`} required>
          <Input
            type="date"
            id={`${id}-date`}
            value={date}
            onChange={(event) => setDate(event.currentTarget.value)}
            required
          />
        </FormField>
        {late ? <p className="text-sm text-warn">期日超過 {late} 件</p> : null}
        {walletId && needsSender ? (
          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-bold">振込元の口座情報</legend>
            {[
              ["clientCode", "委託者コード", 10],
              ["bankCode", "金融機関コード", 4],
              ["branchCode", "支店コード", 3],
              ["accountNumber", "口座番号", 7],
            ].map(([key, label, length]) => (
              <FormField key={key} label={label} htmlFor={`${id}-${key}`} required>
                <Input
                  id={`${id}-${key}`}
                  name={String(key)}
                  inputMode="numeric"
                  maxLength={Number(length)}
                  pattern={`[0-9]{${length}}`}
                  required
                />
              </FormField>
            ))}
            <FormField label="預金種目" htmlFor={`${id}-accountType`}>
              <Select id={`${id}-accountType`} name="accountType">
                <option value="ordinary">普通</option>
                <option value="checking">当座</option>
              </Select>
            </FormField>
            <FormField label="依頼人名義（カナ）" htmlFor={`${id}-holderKana`} required>
              <Input id={`${id}-holderKana`} name="holderKana" maxLength={40} required />
            </FormField>
          </fieldset>
        ) : walletId ? (
          <div>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditSender(true)}>
              振込元の口座情報を直す
            </Button>
          </div>
        ) : null}
        {visibleRepeat ? (
          <Checkbox
            label={already ? `作成済み ${already} 件を含めて作り直す` : "ファイルを作り直す"}
            checked={repeat}
            onChange={(event) => setRepeat(event.currentTarget.checked)}
          />
        ) : null}

        {message ? (
          <p role="alert" className="text-sm text-danger">
            {message}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
