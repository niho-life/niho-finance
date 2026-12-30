"use client";
import type {
  JournalImportPreview,
  JournalImportResult,
  JournalImportInput,
} from "@niho-finance/db";
import {
  ACCOUNT_GROUPS_BY_KIND,
  ACCOUNT_KIND_LABELS,
  ACCOUNT_GROUP_LABELS,
  displayDate,
  type AccountKind,
  type AccountGroup,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { formatAmountDisplay, formatDate, formatDateTime } from "@/lib/format";
import {
  journalFileLastDateAction,
  previewJournalImportAction,
  registerJournalImportAction,
  voidJournalImportAction,
} from "./actions";

type Preview = JournalImportPreview;
type Name = Preview["missing"][number];
type Comparison = Preview["reconciliation"];
type Choice = { id: string; code?: string; kind?: AccountKind; group?: string; parent?: string };
type Choices = Record<string, Choice>;
const key = (name: Name) => JSON.stringify([name.type, name.name, name.source]);
const fields = { opening: "期首", debit: "借方", credit: "貸方", closing: "期末" } as const;
type Field = keyof typeof fields;
const columns = {
  account: "科目",
  subAccount: "補助科目",
  ...fields,
  rowType: "行の種類",
} as const;
const labels = { account: "科目", department: "部門", partner: "取引先", tax: "税区分" };

function Reconciliation({ result }: { result: Comparison }) {
  const [all, setAll] = useState(false);
  const differences = result.rows.filter((row) => row.different);
  const rows = all ? result.rows : differences;
  const accounts = differences.filter((row) => !row.detail).length;
  return (
    <section className="grid gap-3">
      <h2 className="font-bold">照合</h2>
      <p className="font-bold">
        {!result.hasTrialBalance
          ? "残高試算表を入れると、旧ソフトの残高と一致するか確かめられます"
          : result.matched
            ? "すべての科目が旧ソフトの残高試算表と一致しました"
            : `${accounts} 科目に差額があります`}
      </p>
      {result.withoutSubAccounts && (
        <p className="text-sm text-muted">
          補助科目ごとの残高は、この試算表に無いため比べていません
        </p>
      )}
      {result.hasTrialBalance && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead>
                <tr>
                  <th className="text-left">科目</th>
                  <th>区分</th>
                  <th className="text-right">旧ソフト</th>
                  <th className="text-right">この帳簿</th>
                  <th className="text-right">差額</th>
                </tr>
              </thead>
              {rows.map((row, index) => (
                <tbody key={index} className="border-t border-border">
                  {(row.detail ?? (Object.keys(fields) as Field[])).map((field, i, shown) => (
                    <tr key={field}>
                      {i === 0 && (
                        <th
                          className={`text-left align-top py-2 ${row.detail ? "pl-4 font-normal" : ""}`}
                          rowSpan={shown.length}
                        >
                          {row.account}
                        </th>
                      )}
                      <td className="py-2 text-center">{fields[field]}</td>
                      {[row.old, row.book, row.difference].map((item, j) => (
                        <td
                          key={j}
                          className={`num text-right ${j === 2 && BigInt(item[field]) !== 0n ? "font-bold text-danger" : ""}`}
                        >
                          {formatAmountDisplay(BigInt(item[field]))}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <div>
            <Button size="sm" onClick={() => setAll(!all)}>
              {all ? "差額のある科目だけを表示" : "すべての科目を表示"}
            </Button>
          </div>
        </>
      )}
      {result.excluded.length > 0 && (
        <details>
          <summary>照合に使わない行 {result.excluded.length} 件</summary>
          {result.excluded.map((row, i) => (
            <p key={i}>
              {row.fileName} {row.row} 行目 {row.name}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

export function Result({ entry }: { entry: JournalImportResult }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [pending, run] = useTransition();
  return (
    <div className="grid max-w-4xl gap-6">
      <div>
        <h2 className="font-bold">{entry.entryCount} 件の仕訳を登録しました</h2>
        <p>
          {entry.fileName} · 切替日 {formatDate(entry.throughDate.toISOString().slice(0, 10))}
        </p>
        <p>
          {entry.createdBy} · {formatDateTime(entry.createdAt)}
        </p>
      </div>
      <Reconciliation result={entry.reconciliation as unknown as Comparison} />
      {entry.differenceReason && <p>差額が残る理由 {entry.differenceReason}</p>}
      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer font-bold">引き継ぎを取り消す</summary>
        <div className="mt-3 grid gap-3">
          <FormField
            label="取消の理由"
            htmlFor="reason"
            help="一緒に作った科目・補助科目・取引先は残ります"
          >
            <Textarea
              id="reason"
              aria-describedby="reason-help"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </FormField>
          {error && <p role="alert">{error}</p>}
          <div>
            <Button
              variant="danger"
              disabled={pending || !reason.trim()}
              onClick={() => {
                if (
                  !window.confirm(
                    `${entry.entryCount} 件の仕訳を反対仕訳で取り消します。よろしいですか？`,
                  )
                )
                  return;
                run(async () => {
                  const result = await voidJournalImportAction(entry.id, reason);
                  if (result.ok) router.refresh();
                  else setError(result.error);
                });
              }}
            >
              引き継ぎを取り消す
            </Button>
          </div>
        </div>
      </details>
    </div>
  );
}

function Mapping({
  item,
  preview,
  choice,
  change,
}: {
  item: Name;
  preview: Preview;
  choice: Choice;
  change: (choice: Choice) => void;
}) {
  const { subs, segments, partners, taxes } = preview.choices;
  const accounts = preview.choices.accounts.filter((a) => a.kind !== "internal");
  const list =
    item.type === "department"
      ? segments
      : item.type === "partner"
        ? partners
        : item.type === "tax"
          ? taxes.map((t) => ({ id: t.code, name: t.name }))
          : accounts.map((a) => ({ ...a, name: `${a.code} ${a.name}` }));
  const kind = choice.kind ?? "expense";
  return (
    <div className="grid gap-2">
      <Select
        aria-label={item.name}
        value={choice.id}
        onChange={(e) =>
          change({
            id: e.target.value,
            parent: accounts.find((a) => a.name === item.suggestion)?.id,
          })
        }
      >
        <option value="">選択してください</option>
        {item.source?.subAccount && <option value="sub">補助科目を作る</option>}
        {item.type === "account" && <option value="create">科目を作る</option>}
        {item.type === "partner" && <option value="create">取引先を作る</option>}
        {list.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
        {item.type === "account" &&
          subs.map((s) => (
            <option key={s.id} value={`sub:${s.id}`}>
              {accounts.find((a) => a.id === s.accountId)?.name} / {s.name}
            </option>
          ))}
      </Select>
      {choice.id === "create" && item.type === "account" && (
        <>
          <Input
            aria-label="番号"
            placeholder="番号（4桁）"
            value={choice.code ?? ""}
            onChange={(e) => change({ ...choice, code: e.target.value })}
          />
          <Select
            aria-label="種類"
            value={kind}
            onChange={(e) =>
              change({ ...choice, kind: e.target.value as AccountKind, group: undefined })
            }
          >
            {Object.entries(ACCOUNT_KIND_LABELS)
              .filter(([k]) => k !== "internal")
              .map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
          </Select>
          <Select
            aria-label="決算書の区分"
            value={choice.group ?? ACCOUNT_GROUPS_BY_KIND[kind][0]}
            onChange={(e) => change({ ...choice, group: e.target.value })}
          >
            {ACCOUNT_GROUPS_BY_KIND[kind].map((g) => (
              <option key={g} value={g}>
                {ACCOUNT_GROUP_LABELS[g]}
              </option>
            ))}
          </Select>
        </>
      )}
      {choice.id === "sub" && (
        <Select
          aria-label="勘定科目"
          value={choice.parent ?? ""}
          onChange={(e) => change({ ...choice, parent: e.target.value })}
        >
          <option value="">勘定科目を選択</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}

function mappingValues(names: Name[], choices: Choices, preview: Preview | null) {
  const accounts = [],
    departments = [],
    partners = [],
    taxes = [],
    createAccounts: NonNullable<JournalImportInput["createAccounts"]> = [],
    createSubAccounts = [],
    createPartners: string[] = [];
  for (const item of names) {
    const choice = choices[key(item)];
    if (!choice?.id) continue;
    const { id } = choice;
    if (item.source) {
      const { account, subAccount } = item.source;
      if (id === "create") {
        const kind = choice.kind ?? "expense";
        if (!createAccounts.some((a) => a.account === account))
          createAccounts.push({
            account,
            code: choice.code ?? "",
            kind,
            group: (choice.group ?? ACCOUNT_GROUPS_BY_KIND[kind][0]) as AccountGroup,
          });
        if (subAccount) createSubAccounts.push({ account, subAccount });
      } else if (id === "sub")
        createSubAccounts.push({ account, subAccount, accountId: choice.parent });
      else {
        const sub = preview?.choices.subs.find((s) => `sub:${s.id}` === id);
        accounts.push({ ...item.source, accountId: sub?.accountId ?? id, subAccountId: sub?.id });
      }
    } else if (item.type === "department") departments.push([item.name, id]);
    else if (item.type === "partner") {
      if (id === "create") createPartners.push(item.name);
      else partners.push([item.name, id]);
    } else taxes.push([item.name, id]);
  }
  return {
    accounts,
    departments,
    partners,
    taxes,
    createAccounts,
    createSubAccounts,
    createPartners,
  };
}
export function JournalImportForm({ start, end }: { start: string; end: string }) {
  const router = useRouter();
  const [pending, run] = useTransition();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [names, setNames] = useState<Name[]>([]);
  const [balances, setBalances] = useState<
    { columns?: Record<string, number>; excludedRows: number[] }[]
  >([]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [throughDate, setThroughDate] = useState("");
  const chosen = useRef<{ file: File | null; offered: string }>({ file: null, offered: "" });
  /** 切替日 starts at the last entry of the file; a date typed in stays. */
  async function offerThroughDate(file: File | null) {
    chosen.current.file = file;
    if (!file) return;
    const data = new FormData();
    data.set("file", file);
    const result = await journalFileLastDateAction(data).catch(() => null);
    if (!result?.ok || !result.data || chosen.current.file !== file) return;
    const last = result.data > end ? end : result.data;
    if (last < start) return;
    const { offered } = chosen.current;
    chosen.current.offered = last;
    setThroughDate((current) => (current && current !== offered ? current : last));
  }
  /** Another file: what was chosen for a name stays, and is offered when the name comes up again. */
  function reset() {
    setPreview(null);
    setNames([]);
    setBalances([]);
    setReason("");
    setError("");
  }
  function choose(item: Name, choice: Choice) {
    setNames(names.some((name) => key(name) === key(item)) ? names : [...names, item]);
    setChoices({ ...choices, [key(item)]: choice });
    setDirty(true);
  }
  function updateBalance(i: number, patch: Partial<(typeof balances)[number]>) {
    setBalances(balances.map((b, index) => (index === i ? { ...b, ...patch } : b)));
    setDirty(true);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (!data.get("file")) return;
    if (!(data.get("trialBalances") as File)?.size) data.delete("trialBalances");
    const register = canRegister;
    data.set(
      "options",
      JSON.stringify({
        throughDate: data.get("throughDate"),
        ...mappingValues(names, choices, preview),
        trialBalances: balances,
        differenceReason: reason,
        basis: preview?.basis,
      }),
    );
    setError("");
    run(async () => {
      if (register) {
        const result = await registerJournalImportAction(data);
        if (result.ok) router.refresh();
        else {
          setError(result.error);
          setDirty(true);
        }
      } else {
        const result = await previewJournalImportAction(data);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        const known = new Set(names.map(key));
        const { accounts } = result.data.choices;
        const offered: Choices = {};
        for (const item of result.data.missing) {
          const parent = accounts.find((a) => a.name === item.suggestion)?.id;
          const choice =
            choices[key(item)] ??
            (item.source?.subAccount && parent
              ? { id: "sub", parent }
              : // The same name twice in the book is a choice between the two.
                item.type === "partner" &&
                  !result.data.choices.partners.some((p) => p.name === item.name)
                ? { id: "create" }
                : undefined);
          if (choice?.id && !known.has(key(item))) offered[key(item)] = choice;
        }
        setChoices({ ...choices, ...offered });
        setPreview(result.data);
        setNames([...new Map([...names, ...result.data.missing].map((n) => [key(n), n])).values()]);
        setBalances(
          result.data.balances.map(
            (b, i) =>
              balances[i] ?? { excludedRows: [], columns: b.needsColumns ? b.columns : undefined },
          ),
        );
        setDirty(Object.keys(offered).length > 0);
      }
    });
  }
  const blockers = preview?.reasons.filter((r) => r !== "差額が残る理由を入力してください") ?? [];
  const canRegister = preview && !dirty && !blockers.length;
  return (
    <form className="grid max-w-4xl gap-6" onSubmit={submit}>
      <fieldset className="grid gap-4" disabled={pending}>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="仕訳のファイル"
            htmlFor="file"
            help="freee は 仕訳帳 › CSVテンプレートでエクスポート › freee汎用形式"
          >
            <Input
              id="file"
              type="file"
              name="file"
              accept=".csv,.txt"
              required
              aria-describedby="file-help"
              onChange={(e) => {
                reset();
                void offerThroughDate(e.target.files?.[0] ?? null);
              }}
            />
          </FormField>
          <FormField
            label="残高試算表のファイル"
            htmlFor="trialBalances"
            help="freee は 試算表 › CSV・PDFエクスポート。貸借対照表と損益計算書の両方"
          >
            <Input
              id="trialBalances"
              type="file"
              name="trialBalances"
              accept=".csv,.txt"
              multiple
              aria-describedby="trialBalances-help"
              onChange={reset}
            />
          </FormField>
        </div>
        <FormField label="切替日" htmlFor="throughDate">
          <Input
            type="date"
            id="throughDate"
            name="throughDate"
            min={start}
            max={end}
            required
            value={throughDate}
            onChange={(e) => {
              setThroughDate(e.target.value);
              setDirty(true);
            }}
          />
        </FormField>
        {preview && (
          <>
            <p>
              {preview.entryCount} 件{" "}
              {preview.period.from &&
                preview.period.to &&
                `${displayDate(preview.period.from)} 〜 ${displayDate(preview.period.to)}`}
            </p>
            {preview.balances.map((balance, i) => {
              const selection = balances[i]!;
              return (
                <div key={i}>
                  {balance.needsColumns && (
                    <div className="grid gap-2 sm:grid-cols-3">
                      <h3 className="col-span-full font-bold">{balance.fileName} の列</h3>
                      {(Object.keys(columns) as (keyof typeof columns)[]).map((field) => (
                        <FormField
                          key={field}
                          label={columns[field]}
                          htmlFor={`column-${i}-${field}`}
                        >
                          <Select
                            id={`column-${i}-${field}`}
                            value={selection.columns?.[field] ?? -1}
                            onChange={(e) =>
                              updateBalance(i, {
                                columns: { ...selection.columns, [field]: Number(e.target.value) },
                              })
                            }
                          >
                            <option value="-1">選択なし</option>
                            {balance.headers.map((title, j) => (
                              <option key={j} value={j}>
                                {j + 1} 列目 {title}
                              </option>
                            ))}
                          </Select>
                        </FormField>
                      ))}
                    </div>
                  )}
                  {(balance.rows.length > 0 || balance.excluded.length > 0) && (
                    <details>
                      <summary>{balance.fileName} の照合対象</summary>
                      {[
                        ...balance.rows,
                        ...balance.excluded.map((row) => ({ ...row, isTotal: false })),
                      ]
                        .sort((a, b) => a.row - b.row)
                        .map((row) => (
                          <Checkbox
                            key={row.row}
                            id={`exclude-${i}-${row.row}`}
                            label={`${row.row} 行目 ${row.name} を照合に使わない`}
                            checked={selection.excludedRows.includes(row.row)}
                            onChange={(e) =>
                              updateBalance(i, {
                                excludedRows: e.target.checked
                                  ? [...selection.excludedRows, row.row]
                                  : selection.excludedRows.filter((n) => n !== row.row),
                              })
                            }
                          />
                        ))}
                    </details>
                  )}
                </div>
              );
            })}
            {names.length > 0 && (
              <section>
                <h2 className="font-bold">対応</h2>
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className="text-left">旧ソフトの名前</th>
                      <th>本数</th>
                      <th>選択</th>
                    </tr>
                  </thead>
                  <tbody>
                    {names.map((item) => (
                      <tr key={key(item)} className="border-t border-border">
                        <td className="break-all py-2">
                          {labels[item.type]} · {item.name}
                          {item.suggestion && <p className="text-muted">候補 {item.suggestion}</p>}
                        </td>
                        <td className="num text-center">{item.count}</td>
                        <td className="w-1/2 py-2">
                          <Mapping
                            item={item}
                            preview={preview}
                            choice={choices[key(item)] ?? { id: "" }}
                            change={(choice) => choose(item, choice)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
            {preview.automatic.length > 0 && (
              <details>
                <summary>自動で対応付けた {preview.automatic.length} 件</summary>
                <table className="w-full text-sm">
                  <tbody>
                    {preview.automatic
                      .filter((item) => !names.some((name) => key(name) === key(item)))
                      .map((item) => (
                        <tr key={key(item)} className="border-t border-border">
                          <td className="break-all py-2">
                            {labels[item.type]} · {item.name}
                          </td>
                          <td className="py-2">{item.suggestion}</td>
                          <td className="py-2 text-right">
                            <Button size="sm" onClick={() => choose(item, { id: "" })}>
                              対応を変更
                            </Button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </details>
            )}
            {!dirty && (
              <>
                {blockers.map((message) => (
                  <p role="alert" className="font-bold text-danger" key={message}>
                    {message}
                  </p>
                ))}
                {preview.failures.map((failure, i) => (
                  <p key={i}>
                    {failure.fileName} {failure.rowNumber} 行目 {failure.reason}
                  </p>
                ))}
                {!preview.missing.length && !preview.failures.length && (
                  <Reconciliation result={preview.reconciliation} />
                )}
                {preview.needsReason && !preview.missing.length && !preview.failures.length && (
                  <FormField
                    label="差額が残る理由"
                    htmlFor="differenceReason"
                    help={
                      !preview.reconciliation.hasTrialBalance
                        ? "残高試算表と照合していません"
                        : undefined
                    }
                  >
                    <Textarea
                      id="differenceReason"
                      value={reason}
                      required={Boolean(canRegister)}
                      maxLength={1000}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </FormField>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={pending || Boolean(canRegister && preview.needsReason && !reason.trim())}
        >
          {pending ? "処理中…" : canRegister ? `${preview.entryCount} 件の仕訳を登録` : "照合する"}
        </Button>
      </div>
    </form>
  );
}
