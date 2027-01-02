"use client";

import { PARTNER_KINDS, PARTNER_KIND_LABELS } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { createPartnerAction } from "../shared-actions";
import {
  decidePartnerDuplicateAction,
  importPartnerCsvAction,
  loadPartnerMergeCountsAction,
  previewPartnerCsvAction,
} from "./actions";

type Success<T> = T extends { ok: true; data: infer Data } ? Data : never;
type Preview = Success<Awaited<ReturnType<typeof previewPartnerCsvAction>>>;
type MergeCounts = Success<Awaited<ReturnType<typeof loadPartnerMergeCountsAction>>>;
type Duplicate = { first: { id: string; name: string }; second: { id: string; name: string } };

function PartnerCreateSheet({ close }: { close: () => void }) {
  const toast = useToast();
  const form = useFormSubmit(createPartnerAction, {
    onSuccess: () => {
      toast("取引先を追加しました");
      close();
    },
  });
  return (
    <Sheet open onClose={close} title="取引先を追加">
      <form onSubmit={form.onSubmit} className="grid gap-3">
        <label className="grid gap-1 text-sm font-bold">
          名前
          <input
            name="name"
            className="control w-full"
            autoComplete="off"
            maxLength={200}
            required
          />
        </label>
        <label className="grid gap-1 text-sm font-bold">
          区分
          <select name="kind" className="control w-full" defaultValue="vendor">
            {PARTNER_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {PARTNER_KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-bold">
          法人・個人
          <select name="isIndividual" className="control w-full">
            <option value="">未確認</option>
            <option value="corporate">法人</option>
            <option value="individual">個人</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-bold">
          登録番号（任意）
          <input name="invoiceRegistrationNumber" className="control w-full" maxLength={20} />
        </label>
        <FormError error={form.error} />
        <div>
          <Button type="submit" disabled={form.pending}>
            追加する
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

function CsvImportSheet({ close }: { close: () => void }) {
  const toast = useToast();
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function read(file: File | undefined) {
    setPreview(null);
    setError(null);
    setSource("");
    if (!file) return;
    if (file.size > 1_000_000) {
      setError("1 MB 以下の CSV を選んでください");
      return;
    }
    start(async () => {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        const result = await previewPartnerCsvAction(text);
        if (result.ok) {
          setSource(text);
          setPreview(result.data);
        } else setError(result.error);
      } catch {
        setError("UTF-8 の CSV を選んでください");
      }
    });
  }

  const count = preview ? preview.creates + preview.updates : 0;
  return (
    <Sheet open onClose={close} title="取引先の取込">
      <div className="grid gap-3">
        <label className="grid text-sm font-bold">
          CSV ファイル
          <input
            type="file"
            className="min-w-0"
            accept=".csv,text/csv"
            disabled={pending}
            onChange={(event) => read(event.currentTarget.files?.[0])}
          />
        </label>
        {preview ? (
          <>
            <p aria-live="polite" className="text-sm">
              新規 {preview.creates} 件 · 更新 {preview.updates} 件 · エラー {preview.errors.length}{" "}
              件
            </p>
            {preview.errors.length ? (
              <ul className="grid max-h-52 list-disc gap-1 overflow-auto pl-5 text-sm text-danger">
                {preview.errors.map(({ line, reason }) => (
                  <li key={line}>
                    {line} 行目 · {reason}
                  </li>
                ))}
              </ul>
            ) : null}
            <div>
              <Button
                type="button"
                disabled={pending || !count}
                onClick={() =>
                  start(async () => {
                    const result = await importPartnerCsvAction(source, preview.token);
                    if (result.ok) {
                      toast(`${result.data.imported} 件を取り込みました`);
                      close();
                    } else setError(result.error);
                  })
                }
              >
                {count} 件を取り込む
              </Button>
            </div>
          </>
        ) : null}
        {pending ? (
          <p role="status" className="text-sm text-muted">
            処理中…
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

export function PartnerDirectoryMenu({
  query,
  showInactive,
  initialImport = false,
}: {
  query: string;
  showInactive: boolean;
  initialImport?: boolean;
}) {
  const [sheet, setSheet] = useState<"create" | "import" | null>(initialImport ? "import" : null);
  const [csvOpen, setCsvOpen] = useState(false);
  const close = () => setSheet(null);
  const download = new URLSearchParams(query ? { q: query } : undefined);
  if (showInactive) download.set("inactive", "1");
  return (
    <>
      <div className="relative flex flex-wrap gap-2">
        <Button
          type="button"
          aria-expanded={csvOpen}
          variant="secondary"
          size="sm"
          onClick={() => setCsvOpen(!csvOpen)}
        >
          CSV ▾
        </Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          onClick={() => {
            setCsvOpen(false);
            setSheet("create");
          }}
        >
          取引先を追加
        </Button>
        {csvOpen ? (
          <div className="absolute right-0 top-full z-10 mt-1 grid min-w-32 gap-1 rounded-lg border border-border bg-surface p-1 shadow-float">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setCsvOpen(false);
                setSheet("import");
              }}
            >
              取り込む
            </Button>
            <a
              className="rounded px-3 py-2 text-center text-sm font-bold hover:bg-surface-2"
              href={`/settings/partners/csv?${download}`}
            >
              書き出す
            </a>
          </div>
        ) : null}
      </div>
      {sheet === "create" ? <PartnerCreateSheet close={close} /> : null}
      {sheet === "import" ? <CsvImportSheet close={close} /> : null}
    </>
  );
}

export function PartnerDuplicates({ pairs }: { pairs: Duplicate[] }) {
  const router = useRouter();
  const toast = useToast();
  const [listOpen, setListOpen] = useState(false);
  const [pair, setPair] = useState<Duplicate | null>(null);
  const [target, setTarget] = useState("");
  const [counts, setCounts] = useState<Record<string, MergeCounts>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function open(candidate: Duplicate) {
    setTarget(candidate.first.id);
    setPair(candidate);
    setCounts({});
    setError(null);
    start(async () => {
      const [first, second] = await Promise.all([
        loadPartnerMergeCountsAction(candidate.first.id),
        loadPartnerMergeCountsAction(candidate.second.id),
      ]);
      if (!first.ok) setError(first.error);
      else if (!second.ok) setError(second.error);
      else setCounts({ [candidate.first.id]: first.data, [candidate.second.id]: second.data });
    });
  }

  const source = pair ? (target === pair.first.id ? pair.second.id : pair.first.id) : "";
  const linked = counts[source];
  function decide(decision: "merge" | "dismiss") {
    start(async () => {
      const result = await decidePartnerDuplicateAction(source, target, decision);
      if (result.ok) {
        setPair(null);
        toast(decision === "merge" ? "取引先をまとめました" : "別の取引先として残しました");
        router.refresh();
      } else setError(result.error);
    });
  }

  if (!pairs.length) return null;
  return (
    <div className="mb-3 border-b border-border pb-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={listOpen}
        onClick={() => setListOpen(!listOpen)}
      >
        まとめられそうな取引先 {pairs.length} 組
      </Button>
      {listOpen ? (
        <ul className="grid gap-2 py-2">
          {pairs.map((candidate) => (
            <li
              key={`${candidate.first.id}:${candidate.second.id}`}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <span className="break-all">
                {candidate.first.name}・{candidate.second.name}
              </span>
              <Button type="button" variant="secondary" size="sm" onClick={() => open(candidate)}>
                確認する
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        open={!!pair}
        title="取引先の統合"
        confirmLabel="まとめる"
        pending={pending}
        error={error}
        confirmDisabled={!linked}
        onConfirm={() => decide("merge")}
        onCancel={() => setPair(null)}
      >
        {pair ? (
          <>
            <fieldset className="grid gap-2">
              <legend className="mb-2 font-bold">残す名前</legend>
              {[pair.first, pair.second].map((option) => (
                <label key={option.id} className="flex min-w-0 gap-2">
                  <input
                    type="radio"
                    name="merge-target"
                    checked={target === option.id}
                    onChange={() => setTarget(option.id)}
                  />
                  <span className="break-all">{option.name}</span>
                </label>
              ))}
            </fieldset>
            {linked ? (
              <p className="my-2">
                取引 {linked.entries} 件・請求書 {linked.invoices} 件・証憑 {linked.documents}{" "}
                件から統合先を参照します。振込名義 {linked.payerNames} 件を引き継ぎます。
              </p>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => decide("dismiss")}
            >
              別の取引先として残す
            </Button>
          </>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
