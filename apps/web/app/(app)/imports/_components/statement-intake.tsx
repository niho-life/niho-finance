"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { WalletSheet } from "../../settings/wallets/wallets-table";
import { WALLET_KIND_LABELS } from "@niho-finance/ledger";
import type { ComponentProps } from "react";
import { Select } from "@/components/ui/form";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { inspectStatementFileAction, intakeStatementFileAction } from "../actions";
import { CsvImportForm } from "../csv/csv-import-form";
import { formatJapanDate } from "../_lib/format";
import { fileProblem, intakeOrder, retryRows, send } from "../_lib/intake";
import type {
  CsvFormatOption,
  CsvWalletOption,
  StatementIntakeView,
  StatementMail,
} from "../_lib/types";
import { DropZone } from "@/components/drop-zone";

interface Row extends StatementIntakeView {
  /** Sent back with the import, which then lets the sender's next statements in. */
  mail?: StatementMail;
  id: number;
  file: File;
  /** The wallet the owner chose; empty while the server decides. */
  walletId?: string;
}

const columns = {
  columns: "minmax(0,1.4fr) minmax(0,0.9fr) minmax(0,1.1fr) 240px",
  mobileColumns: "minmax(0,1fr) minmax(0,1fr)",
};

const labels = {
  ready: "取込待ち",
  duplicate: "取込済み",
  wallet: "口座を選ぶ",
  review: "内容を確かめる",
  unreadable: "読めない",
};

function failed(file: File, id: number, reason: string): Row {
  return {
    id,
    file,
    outcome: null,
    inspection: {
      recognized: false,
      empty: false,
      section: 0,
      sectionCount: 1,
      status: "unreadable",
      reason,
      wallet: null,
      candidates: [],
      accountLabel: null,
      accountProblem: null,
      period: null,
      rowCount: 0,
      imported: null,
    },
  };
}

function ResultsRow({
  row,
  busy,
  suggested,
  onChoose,
  onAddWallet,
  onReview,
}: {
  row: Row;
  busy: boolean;
  /** The wallet chosen last: files of one card usually come together. */
  suggested: string;
  onChoose: (walletId: string) => void;
  onAddWallet: () => void;
  onReview: () => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const { file, inspection, outcome } = row;
  const { wallet, candidates, period, rowCount, status, imported, accountLabel, reason } =
    inspection;
  // With an account number the other files of the wallet are already settled: this is another one.
  const suggestion =
    candidates.length === 1
      ? candidates[0]!.id
      : !accountLabel && candidates.some((item) => item.id === suggested)
        ? suggested
        : "";
  const walletId = chosen ?? suggestion;
  const batchId = outcome?.batchId ?? imported?.batchId;
  const account = wallet?.name ?? accountLabel;
  const dates = period
    ? formatDate(period.from) + (period.from === period.to ? "" : " – " + formatDate(period.to))
    : null;
  const count = outcome
    ? "新規 " +
      outcome.importedCount +
      " 件" +
      (outcome.duplicateCount ? "・重複 " + outcome.duplicateCount + " 件" : "")
    : imported
      ? formatJapanDate(imported.executedAt) + " に取込"
      : rowCount
        ? rowCount + " 件"
        : null;
  return (
    <TableRow {...columns}>
      <Td className="break-all font-bold">
        {file.name}
        {row.mail?.sender && (
          <span className="block text-[12px] font-normal text-muted">{row.mail.sender}</span>
        )}
        <span className="num flex flex-wrap gap-x-2 break-normal text-[12px] font-normal text-muted">
          {account && <span className="md:hidden">{account}</span>}
          {dates && <span>{dates}</span>}
          {count && <span>{count}</span>}
        </span>
      </Td>
      <Td sm="hide" className="break-words">
        {account ?? "—"}
        {wallet && accountLabel && (
          <span className="block text-[12px] text-muted">{accountLabel}</span>
        )}
      </Td>
      <Td className="break-words text-[13px]">
        <span className="font-bold">{outcome ? "取り込んだ" : labels[status]}</span>
        {reason && reason !== "口座を選んでください" && (
          <span className="block text-muted">{reason}</span>
        )}
      </Td>
      <span role="cell" data-sm="full" className="flex min-w-0 items-center justify-end gap-2">
        {batchId ? (
          <ButtonLink size="sm" href={`/imports/${batchId}`}>
            結果を開く
          </ButtonLink>
        ) : status === "ready" && wallet ? (
          <Button size="sm" disabled={busy} onClick={() => onChoose(wallet.id)}>
            取り込む
          </Button>
        ) : status === "wallet" ? (
          <>
            <Select
              aria-label={[file.name, accountLabel].filter(Boolean).join(" ") + "の口座"}
              className="min-w-0 flex-1"
              value={walletId}
              disabled={busy}
              onChange={(event) =>
                event.target.value === "add" ? onAddWallet() : setChosen(event.target.value)
              }
            >
              <option value="">口座を選ぶ</option>
              {candidates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
              <option value="add">口座を追加</option>
            </Select>
            <Button size="sm" disabled={busy || !walletId} onClick={() => onChoose(walletId)}>
              取り込む
            </Button>
          </>
        ) : status === "review" ? (
          <Button size="sm" disabled={busy} onClick={onReview}>
            内容を確かめる
          </Button>
        ) : null}
      </span>
    </TableRow>
  );
}

export function StatementIntake({
  wallets,
  walletOptions,
  formats,
  maxBytes,
  initial,
}: {
  initial?: { id: string; name: string | null; mail: StatementMail } | null;
  wallets: CsvWalletOption[];
  walletOptions: Omit<ComponentProps<typeof WalletSheet>, "onClose" | "wallet">;
  formats: CsvFormatOption[];
  maxBytes: number;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState<Row | null>(null);
  const [created, setCreated] = useState<CsvWalletOption[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<Row | null>(null);
  const [suggested, setSuggested] = useState("");
  const latest = useRef<Row[]>([]);
  const pending = useRef<File[][]>([]);
  const running = useRef(false);
  const nextId = useRef(0);
  const opened = useRef(new Set<string>());

  function show(next: Row[]) {
    latest.current = next;
    setRows(next);
  }

  function update(row: Row) {
    show(latest.current.map((item) => (item.id === row.id ? row : item)));
  }

  async function inspect(file: File): Promise<Row[]> {
    const problem = fileProblem(file, maxBytes);
    if (problem) return [failed(file, nextId.current++, problem)];
    const form = new FormData();
    form.set("file", file);
    const result = await send(() => inspectStatementFileAction(form));
    if (!result.ok) return [failed(file, nextId.current++, result.error)];
    return result.data.map((inspection) => ({
      file,
      id: nextId.current++,
      inspection,
      outcome: null,
    }));
  }

  async function intake(row: Row) {
    const form = new FormData();
    form.set("file", row.file);
    form.set("section", String(row.inspection.section));
    if (row.walletId) form.set("walletId", row.walletId);
    if (row.mail) form.set("mailId", row.mail.id);
    const result = await send(() => intakeStatementFileAction(form));
    const next = result.ok
      ? { ...row, ...result.data }
      : {
          ...row,
          inspection: { ...row.inspection, status: "unreadable" as const, reason: result.error },
        };
    update(next);
    return next;
  }

  async function process(files: File[]) {
    const inspected: Row[][] = [];
    let index = 0;
    async function worker() {
      while (index < files.length) {
        const position = index++;
        inspected[position] = await inspect(files[position]!);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));
    const ordered = intakeOrder(inspected.flat());
    show([...latest.current, ...ordered]);
    let imported = false;
    for (const row of ordered) {
      if (row.inspection.status !== "unreadable" && row.inspection.status !== "duplicate") {
        imported = !!(await intake(row)).outcome || imported;
      }
    }
    if (imported) await retry();
  }

  /** An import settles others: it saves a format, a source key and the balance they follow. */
  async function retry() {
    let imported = true;
    while (imported) {
      imported = false;
      for (const row of retryRows(latest.current).filter((item) => !item.mail)) {
        imported = !!(await intake(row)).outcome || imported;
      }
    }
  }

  async function run(first?: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await first?.();
      while (pending.current.length) await process(pending.current.shift()!);
    } finally {
      running.current = false;
      setBusy(false);
      router.refresh();
    }
  }

  function choose(row: Row, walletId: string) {
    setSuggested(walletId);
    void run(async () => {
      if ((await intake({ ...row, walletId })).outcome) await retry();
    });
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    if (files.length > 50) {
      setError("一度に選べるのは 50 ファイルまでです");
      return;
    }
    setError("");
    pending.current.push(files);
    void run();
  }

  const loadInitial = useEffectEvent(async (signal: AbortSignal) => {
    const document = initial;
    if (!document) return;
    try {
      const response = await fetch(`/api/documents/${encodeURIComponent(document.id)}/file`, {
        signal,
      });
      if (!response.ok) throw new Error("not found");
      const name = document.name ?? "明細.csv";
      const file = new File(
        [await response.blob()],
        /\.(csv|txt)$/i.test(name) ? name : name + ".csv",
        {
          type: "text/csv",
        },
      );
      if (signal.aborted) return;
      const inspected = await inspect(file);
      if (signal.aborted) return;
      opened.current.add(document.id);
      // Opening the review must never approve a sender or import a ready section.
      show([
        ...intakeOrder(inspected).map((row) => ({ ...row, mail: document.mail })),
        ...latest.current,
      ]);
    } catch {
      if (!signal.aborted) setError("明細のファイルを取得できませんでした");
    }
  });

  const initialId = initial?.id;
  useEffect(() => {
    if (!initialId || opened.current.has(initialId)) return;
    const controller = new AbortController();
    void loadInitial(controller.signal);
    return () => controller.abort();
  }, [initialId]);

  function addWallet(wallet: Pick<CsvWalletOption, "id" | "name" | "kind">) {
    setCreated((current) => [
      ...current,
      { ...wallet, kindLabel: WALLET_KIND_LABELS[wallet.kind], importer: null, config: null },
    ]);
    if (adding) {
      setReview({
        ...adding,
        inspection: { ...adding.inspection, wallet: { id: wallet.id, name: wallet.name } },
      });
    }
  }
  const choices = [
    ...wallets,
    ...created.filter((item) => !wallets.some((wallet) => wallet.id === item.id)),
  ];
  if (review?.inspection.wallet) {
    return (
      <div className="mb-8">
        <CsvImportForm
          wallets={choices}
          walletOptions={walletOptions}
          onCreated={addWallet}
          formats={formats}
          initialWalletId={review.inspection.wallet.id}
          file={review.file}
          section={review.inspection.section}
          mail={review.mail}
          accountLabel={review.inspection.accountLabel}
          accountProblem={review.inspection.accountProblem}
          onBack={() => setReview(null)}
          onImported={(wallet, preview, outcome) => {
            update({
              ...review,
              outcome,
              inspection: {
                ...review.inspection,
                wallet: { id: wallet.id, name: wallet.name },
                period: preview.period,
                rowCount: preview.rowCount,
                status: "ready",
                reason: null,
              },
            });
            setReview(null);
            setSuggested(wallet.id);
            void run(retry);
          }}
        />
      </div>
    );
  }

  const imported = rows.filter((row) => row.outcome).length;
  const duplicates = rows.filter((row) => row.inspection.status === "duplicate").length;
  const unreadable = rows.filter((row) => row.inspection.status === "unreadable").length;
  const waiting = rows.filter(
    (row) => !row.outcome && ["ready", "review", "wallet"].includes(row.inspection.status),
  ).length;
  return (
    <section aria-label="明細のファイル" className="mb-8 flex flex-col gap-3">
      <DropZone onFiles={addFiles} />
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-[13px] text-muted">
          {busy && "取込中… "}
          {rows.length > 0 &&
            `取り込んだ ${imported} 件・取込済み ${duplicates} 件・確認待ち ${waiting} 件・読めない ${unreadable} 件`}
        </p>
        {!busy && rows.some((row) => row.outcome?.importedCount) && (
          <ButtonLink href="/actions/statements">未処理の明細を開く</ButtonLink>
        )}
      </div>
      {rows.length > 0 && (
        <Table label="取込の結果" minWidth={720}>
          <TableHead {...columns}>
            <Th>ファイル名</Th>
            <Th>口座</Th>
            <Th>状態</Th>
            <Th />
          </TableHead>
          {rows.map((row) => (
            <ResultsRow
              key={row.id}
              row={row}
              busy={busy}
              suggested={suggested}
              onChoose={(walletId) => choose(row, walletId)}
              onAddWallet={() => setAdding(row)}
              onReview={() => setReview(row)}
            />
          ))}
        </Table>
      )}
      {adding ? (
        <WalletSheet
          {...walletOptions}
          wallet={null}
          onCreated={addWallet}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </section>
  );
}
