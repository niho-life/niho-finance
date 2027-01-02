"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  decodeCsvBytes,
  detectDelimiter,
  parseCsvTable,
  toCsv,
  CSV_CONTENT_TYPES,
} from "@niho-finance/ledger";
import type { ImportInput, ImportPreview, importFields, importCustomers } from "@niho-finance/db";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { DropZone } from "@/components/drop-zone";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import type { Context } from "../data";
import { Review } from "./review";
import { previewImportAction, importAction, previewUndoAction, undoAction } from "./actions";

type History = {
  id: string;
  name: string;
  date: string;
  creator: string;
  added: number;
  appended: number;
  undone: string | null;
  canUndo: boolean;
};
type Settings = Omit<ImportInput, "table">;
type Result = Awaited<ReturnType<typeof importCustomers>>;
type Draft = { file: File; settings: Settings; preview: ImportPreview };
function payload(file: File, settings: Settings) {
  const data = new FormData();
  data.set("file", file);
  data.set("settings", JSON.stringify(settings));
  return data;
}
async function saveSkipped(draft: Draft, result: Result) {
  const { text } = decodeCsvBytes(new Uint8Array(await draft.file.arrayBuffer()));
  const table = parseCsvTable(text, detectDelimiter(text));
  const header = draft.preview.columns.map((c) => c.title);
  const csv = toCsv([
    [...header, "理由"],
    ...result.skippedRows.map((r) => [
      ...header.map((_, i) => table[r.number - 1]?.[i] ?? ""),
      r.reason,
    ]),
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: CSV_CONTENT_TYPES.utf8 }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "取り込まなかった行.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function HistoryList({ history }: { history: History[] }) {
  const [confirmation, setConfirmation] = useState<{
    id: string;
    removed: number;
    kept: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  async function check(id: string) {
    setBusy(true);
    setError("");
    const result = await previewUndoAction(id);
    if (result.ok) setConfirmation({ id, ...result.data });
    else setError(result.error);
    setBusy(false);
  }
  async function undo() {
    if (!confirmation) return;
    setBusy(true);
    const result = await undoAction(confirmation.id);
    if (result.ok) {
      setConfirmation(null);
      toast("取り込みを取り消しました");
    } else setError(result.error);
    setBusy(false);
  }
  if (!history.length) return null;
  return (
    <section className="mt-8">
      <h2 className="mb-3 font-bold">取り込みの履歴</h2>
      {history.map((row) => (
        <div
          key={row.id}
          className="flex flex-wrap items-center gap-3 border-b border-border py-3 text-sm"
        >
          <span>{row.date}</span>
          {row.undone ? (
            row.name
          ) : (
            <Link
              className="font-bold underline"
              href={"/customers/list?import=" + encodeURIComponent(row.id)}
            >
              {row.name}
            </Link>
          )}
          <span>{row.creator}</span>
          <span>
            追加 {row.added} 件・追記 {row.appended} 件
          </span>
          {row.undone
            ? row.undone
            : row.canUndo && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void check(row.id)}
                >
                  取り消す
                </Button>
              )}
        </div>
      ))}
      {!confirmation && error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={!!confirmation}
        title="取り込みを取り消しますか"
        variant="danger"
        confirmLabel="取り込みを取り消す"
        pending={busy}
        error={error}
        onCancel={() => {
          setError("");
          setConfirmation(null);
        }}
        onConfirm={() => void undo()}
      >
        <p>顧客 {confirmation?.removed} 件を削除し、追記した内容を元に戻します。</p>
        {!!confirmation?.kept && <p>その後に記録や変更がある {confirmation.kept} 件は残します。</p>}
      </ConfirmDialog>
    </section>
  );
}
export function CustomerImportForm({
  context,
  history,
  fields,
}: {
  context: Context;
  history: History[];
  fields: typeof importFields;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const paste = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();
  const { destination, cancelNavigation } = useDraftNavigation(!!draft && !result);
  async function load(file: File, settings: Settings) {
    setError("");
    if (/\.(xlsx|xls|numbers)$/iu.test(file.name)) {
      setError("Excel のファイルは読めません。表を選んでコピーし、貼り付けてください");
      paste.current?.focus();
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("表は 10 MB までです");
      return;
    }
    setBusy(true);
    try {
      const response = await previewImportAction(payload(file, settings));
      if (response.ok) setDraft({ file, settings, preview: response.data });
      else setError(response.error);
    } catch {
      setError("表を読み取れません。もう一度試してください");
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    setResult(null);
    setDraft(null);
    setError("");
  }
  const title = draft?.settings.fileName ?? "貼り付けた表";
  return (
    <>
      {error && (
        <p role="alert" className="mb-3 text-danger">
          {error}
        </p>
      )}
      {!draft ? (
        <div className="grid gap-4 md:grid-cols-2">
          <DropZone
            title="CSV のファイルをここにドロップ"
            hint="またはクリックして選ぶ"
            multiple={false}
            onFiles={(files) => {
              if (!busy && files[0]) void load(files[0], { fileName: files[0].name });
            }}
          />
          <FormField label="Excel の表を貼り付け" htmlFor="paste" help="見出しの行を含めます">
            <textarea
              id="paste"
              ref={paste}
              disabled={busy}
              className="control min-h-28"
              onPaste={(e) => {
                e.preventDefault();
                const text = e.clipboardData.getData("text/plain");
                if (text) void load(new File([text], "table.csv"), { fileName: null });
              }}
            />
          </FormField>
        </div>
      ) : result ? (
        <section>
          <h2 className="font-bold">{title} を取り込みました</h2>
          <p className="my-3">
            追加 {result.added} 件・追記 {result.appended} 件
            {result.skipped > 0 && `・取り込まなかった行 ${result.skipped} 行`}
          </p>
          <div className="flex flex-wrap gap-2">
            <ButtonLink
              href={"/customers/list?import=" + encodeURIComponent(result.id)}
              variant="primary"
            >
              顧客を見る
            </ButtonLink>
            {!!result.skipped && (
              <Button onClick={() => void saveSkipped(draft, result)}>
                取り込まなかった行を保存
              </Button>
            )}
            <Button onClick={reset}>続けて取り込む</Button>
          </div>
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b>
              {title}・{draft.preview.rows.length} 行
            </b>
            <Button disabled={busy} onClick={reset}>
              別の表にする
            </Button>
          </div>
          <Review
            key={draft.preview.token}
            context={context}
            fields={fields}
            preview={draft.preview}
            settings={draft.settings}
            busy={busy}
            change={(settings) => void load(draft.file, { ...draft.settings, ...settings })}
            submit={async (choices) => {
              setBusy(true);
              setError("");
              try {
                const response = await importAction(
                  payload(draft.file, draft.settings),
                  draft.preview.token,
                  choices,
                );
                if (response.ok) setResult(response.data);
                else setError(response.error);
              } catch {
                setError("取り込めませんでした。もう一度試してください");
              } finally {
                setBusy(false);
              }
            }}
          />
        </>
      )}
      {busy && <p role="status">処理中…</p>}
      <HistoryList history={history} />
      <ConfirmDialog
        open={!!destination}
        title="取り込みをやめますか"
        confirmLabel="移動する"
        onCancel={cancelNavigation}
        onConfirm={() => {
          if (destination) router.push(destination);
        }}
      >
        入れた表と取り込み方の選択が消えます。
      </ConfirmDialog>
    </>
  );
}
