"use client";

import type { OfficeBody } from "@niho-finance/office/types";
import { useRouter } from "next/navigation";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
  type Ref,
} from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import { ExcelEditor } from "../editor/excel-editor";
import type { FileHandle } from "../editor/file-handle";
import { CsvEditor, TextEditor } from "../editor/plain-editors";
import { ItemFrame, type FrameItem, type FrameVersion } from "./frame";
import { fileUrl, Preview, type VersionView } from "./preview";
import { useReplace } from "./replace";

// The editor is large: only a Word file loads it.
const WordEditor = lazy(() =>
  import("../editor/word-editor").then((module) => ({ default: module.WordEditor })),
);

interface Loaded {
  versionId: string;
  canEdit: boolean;
  body: OfficeBody;
}

const OFFLINE = "つながりませんでした。もう一度試してください";

async function answerOf(response: Response) {
  const answer = (await response.json().catch(() => null)) as { error?: string } | null;
  return { ok: response.ok, status: response.status, answer, error: answer?.error ?? OFFLINE };
}

/** Word, Excel, CSV and text: read here, and written in the same place (40-library §10). */
export function LibraryOffice({
  item,
  folderId,
  version,
  versions,
}: {
  item: FrameItem;
  folderId: string | null;
  version: VersionView;
  versions: readonly FrameVersion[];
}) {
  const router = useRouter();
  const toast = useToast();
  const replace = useReplace(item);
  const handle = useRef<FileHandle>(null);
  const page = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Why the content cannot be shown. */
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** Someone saved first: what was written stays here, to be copied. */
  const [moved, setMoved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  /** Another try throws away what the editor holds. */
  const [round, setRound] = useState(0);
  const [height, setHeight] = useState(0);
  const [saving, startSaving] = useTransition();
  const navigation = useDraftNavigation(editing && dirty);

  const source = `/library/${item.id}/content${version.current ? "" : `?version=${version.id}`}`;
  useEffect(() => {
    if (editing) return;
    const stop = new AbortController();
    void (async () => {
      try {
        const { ok, answer, error } = await answerOf(await fetch(source, { signal: stop.signal }));
        if (stop.signal.aborted) return;
        // The page keeps its height while the editor of the new version is made.
        setHeight(page.current?.offsetHeight ?? 0);
        if (ok) setLoaded(answer as Loaded);
        setProblem(ok ? null : error);
      } catch {
        if (!stop.signal.aborted) setProblem(OFFLINE);
      }
    })();
    return () => stop.abort();
  }, [editing, source, version.id]);

  function leave() {
    setEditing(false);
    setDirty(false);
    setMoved(false);
    setError(null);
    setAsking(false);
    setRound(round + 1);
  }

  function save() {
    const edit = handle.current?.read();
    if (!loaded || !edit) return leave();
    setError(null);
    startSaving(async () => {
      try {
        const { ok, status, error } = await answerOf(
          await fetch(`/library/${item.id}/content`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ versionId: loaded.versionId, edit }),
          }),
        );
        if (status === 409) return setMoved(true);
        if (!ok) return setError(error);
        toast("保存しました");
        setEditing(false);
        setDirty(false);
        // Its places in the file are the old ones until the new version is here.
        setLoaded({ ...loaded, canEdit: false });
        router.refresh();
      } catch {
        setError(OFFLINE);
      }
    });
  }

  const saveNow = useEffectEvent(save);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    if (saving || moved) return;
    // A cell keeps what is being typed when it loses the focus.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setTimeout(() => saveNow());
  });
  useEffect(() => {
    if (!editing) return;
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [editing]);

  const big = "max-md:min-h-11";
  // Known before the content is: the buttons do not move when it arrives.
  const canEdit = item.canEdit && version.current && loaded?.canEdit !== false && !problem;
  return (
    <ItemFrame
      // Nothing else is done to the file while it is written.
      item={editing ? { ...item, canEdit: false, confirm: null } : item}
      folderId={folderId}
      shown={version}
      versions={editing ? [] : versions}
      wide={loaded?.body.kind === "excel" || loaded?.body.kind === "csv"}
      busy={replace.pending}
      error={replace.error ?? error}
      actions={
        editing ? (
          <>
            <Button
              className={big}
              disabled={saving}
              onClick={() => (handle.current?.read() ? setAsking(true) : leave())}
            >
              やめる
            </Button>
            {moved ? null : (
              <Button variant="primary" className={big} disabled={saving} onClick={save}>
                {saving ? "保存中" : "保存する"}
              </Button>
            )}
          </>
        ) : (
          <>
            <a
              href={fileUrl(item.id, version, true)}
              className={buttonClass({
                variant: canEdit ? "secondary" : "primary",
                className: big,
              })}
            >
              ダウンロード
            </a>
            {canEdit ? (
              <Button
                variant="primary"
                className={big}
                disabled={!loaded}
                onClick={() => setEditing(true)}
              >
                編集
              </Button>
            ) : null}
          </>
        )
      }
      menu={replace.menu}
    >
      {replace.input}
      {moved ? (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-danger px-4 py-3 text-sm"
        >
          <span className="min-w-0 flex-1 basis-80 font-bold">
            ほかの人が先に保存したため、この変更は保存されていません
          </span>
          <Button
            size="sm"
            className={big}
            onClick={() =>
              void handle.current?.copy().then(
                () => toast("コピーしました"),
                () => toast("コピーできませんでした。文字を選んでコピーしてください"),
              )
            }
          >
            書いた内容をコピー
          </Button>
          <Button
            size="sm"
            className={big}
            onClick={() => {
              leave();
              router.refresh();
            }}
          >
            最新の内容を開く
          </Button>
        </div>
      ) : null}
      {problem ? (
        <>
          {version.view ? <p className="mb-3 text-sm text-muted">{problem}</p> : null}
          <Preview itemId={item.id} name={item.name} version={version} note={problem} />
        </>
      ) : loaded ? (
        <div ref={page} style={{ minHeight: editing ? undefined : height }}>
          <Content
            key={`${loaded.versionId}:${round}`}
            name={item.name}
            loaded={loaded}
            editable={editing && !saving && !moved}
            handle={handle}
            onChange={() => setDirty(true)}
            onBroken={() => setProblem("中身を正しく読めませんでした")}
          />
        </div>
      ) : (
        <p role="status" className="min-h-[60dvh] text-sm text-muted">
          読み込み中…
        </p>
      )}
      <ConfirmDialog
        open={asking || navigation.destination !== null}
        title="変更を保存せずにやめますか"
        confirmLabel="保存せずにやめる"
        variant="danger"
        onCancel={() => {
          setAsking(false);
          navigation.cancelNavigation();
        }}
        onConfirm={() => {
          const { destination } = navigation;
          navigation.cancelNavigation();
          leave();
          if (destination) router.push(destination);
        }}
      />
    </ItemFrame>
  );
}

function Content({
  name,
  loaded: { body, versionId },
  editable,
  handle,
  onChange,
  onBroken,
}: {
  name: string;
  loaded: Loaded;
  editable: boolean;
  handle: Ref<FileHandle>;
  onChange: () => void;
  onBroken: () => void;
}) {
  const common = { name, editable, handle, onChange };
  switch (body.kind) {
    case "word":
      return (
        <div className="max-w-[46rem]">
          {body.notes.length ? (
            <p className="mb-3 text-[13px] text-muted">
              {body.notes.map(({ label, count }) => `${label} ${count} 件`).join("・")}
              {editable && body.notes.some(({ label }) => label === "変更履歴")
                ? "。直した段落の変更履歴は、反映した形で確定します"
                : ""}
            </p>
          ) : null}
          <Suspense fallback={<div className="min-h-[60dvh]" />}>
            <WordEditor {...common} versionId={versionId} body={body} onBroken={onBroken} />
          </Suspense>
        </div>
      );
    case "excel":
      return <ExcelEditor {...common} body={body} />;
    case "csv":
      return <CsvEditor {...common} body={body} />;
    case "text":
      return <TextEditor {...common} body={body} />;
  }
}
