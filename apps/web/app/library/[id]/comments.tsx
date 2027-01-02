"use client";

import type { CommentAnchor } from "@niho-finance/db/library-comment-rules";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import {
  commentAction,
  deleteCommentAction,
  editCommentAction,
  resolveCommentAction,
} from "../actions";
import { CommentBox, type Person } from "./comment-box";
import { useMarks, usePicked } from "./marks";

export interface CommentView {
  id: string;
  author: string;
  at: string;
  body: string;
  mentions: readonly Person[];
  edited: boolean;
  deleted: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export interface ThreadView extends CommentView {
  anchor: CommentAnchor | null;
  /** Who settled it and when. */
  resolved: string | null;
  replies: readonly CommentView[];
}

export interface CommentsView {
  canComment: boolean;
  people: readonly Person[];
  threads: readonly ThreadView[];
  /** The comment a notice leads to. */
  target: string | null;
}

type Run = (
  call: () => Promise<{ ok: true } | { ok: false; error: string }>,
  done: string,
) => Promise<boolean>;

const threadOf = (view: CommentsView | null, comment: string | null) =>
  view?.threads.find(
    ({ id, replies }) => id === comment || replies.some((row) => row.id === comment),
  )?.id ?? null;

/** The comments on one resource: the button in the head, the column, and the marks in the text. */
export function useComments({
  itemId,
  view,
  page,
  marked,
}: {
  itemId: string;
  view: CommentsView | null;
  page: RefObject<HTMLElement | null>;
  /** The text on the page can carry marks: a document, as it is now. */
  marked: boolean;
}) {
  const target = view?.target ?? null;
  const [open, setOpen] = useState(target !== null);
  const [active, setActive] = useState(() => threadOf(view, target));
  const [seen, setSeen] = useState(target);
  const [anchor, setAnchor] = useState<CommentAnchor | null>(null);
  if (target !== seen) {
    setSeen(target);
    setOpen(target !== null);
    setActive(threadOf(view, target));
  }

  const marks = useMemo(
    () =>
      marked && view
        ? [
            ...view.threads.flatMap(({ id, anchor: on, resolved }) =>
              on && !resolved ? [{ id, anchor: on }] : [],
            ),
            ...(anchor ? [{ id: "new", anchor }] : []),
          ]
        : null,
    [marked, view, anchor],
  );
  const { found, show } = useMarks({
    page,
    marks,
    active: anchor ? "new" : active,
    onPress: (id) => {
      if (id === "new") return;
      setActive(id);
      setOpen(true);
    },
  });
  const picked = usePicked(page, marked && view?.canComment === true);

  // From a notice: the words come on the page after it is drawn.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!target || !active || shown.current === target || !found.includes(active)) return;
    shown.current = target;
    show(active);
  }, [target, active, found, show]);

  if (!view) return { open: false, button: null, panel: null, picker: null };
  const count = view.threads.filter(({ resolved }) => !resolved).length;
  const close = () => {
    setOpen(false);
    setActive(null);
    setAnchor(null);
  };

  return {
    open,
    button:
      view.canComment || view.threads.length ? (
        <Button
          className="max-md:min-h-11"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
        >
          コメント{count ? <span className="num ml-1.5 text-muted">{count}</span> : null}
        </Button>
      ) : null,
    panel: open ? (
      <Panel
        itemId={itemId}
        view={view}
        found={found}
        active={active}
        anchor={anchor}
        onAnchor={setAnchor}
        onShow={(id) => {
          setActive(id);
          show(id);
        }}
        onActive={setActive}
        onClose={close}
      />
    ) : null,
    picker:
      picked && !anchor ? (
        <div className="absolute z-20" style={{ top: picked.top, right: picked.right }}>
          <Button
            size="sm"
            className="shadow-float max-md:min-h-11"
            // The words stay selected.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              setAnchor(picked.anchor);
              setActive(null);
              setOpen(true);
              getSelection()?.removeAllRanges();
            }}
          >
            コメント
          </Button>
        </div>
      ) : null,
  };
}

function Panel({
  itemId,
  view,
  found,
  active,
  anchor,
  onAnchor,
  onShow,
  onActive,
  onClose,
}: {
  itemId: string;
  view: CommentsView;
  found: readonly string[];
  active: string | null;
  anchor: CommentAnchor | null;
  onAnchor: (anchor: CommentAnchor | null) => void;
  onShow: (id: string) => void;
  onActive: (id: string | null) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const list = useRef<HTMLElement>(null);

  useEffect(() => {
    list.current?.querySelector("article[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run: Run = (call, done) =>
    new Promise((resolve) => {
      setError(null);
      startTransition(async () => {
        const result = await call().catch(() => null);
        if (result?.ok) {
          toast(done);
          router.refresh();
        } else
          setError(result?.error ?? "コメントの操作を完了できませんでした。もう一度試してください");
        resolve(result?.ok === true);
      });
    });

  // In the order of the document, then the ones on the whole of it.
  const place = (id: string) => (found.includes(id) ? found.indexOf(id) : found.length);
  const open = view.threads
    .filter(({ resolved }) => !resolved)
    .sort((a, b) => place(a.id) - place(b.id));
  const settled = view.threads.filter(({ resolved }) => resolved);
  const draw = (thread: ThreadView) => (
    <Thread
      key={thread.id}
      itemId={itemId}
      thread={thread}
      people={view.people}
      canComment={view.canComment}
      active={thread.id === active}
      pending={pending}
      run={run}
      onShow={found.includes(thread.id) ? () => onShow(thread.id) : null}
      onActive={() => onActive(thread.id)}
    />
  );

  return (
    <aside
      ref={list}
      aria-label="コメント"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="flex flex-col gap-3 overflow-y-auto bg-surface text-sm max-lg:fixed max-lg:inset-x-0 max-lg:bottom-[var(--selection-height,0px)] max-md:bottom-[calc(4rem+env(safe-area-inset-bottom)+var(--selection-height,0px))] max-lg:z-30 max-lg:max-h-[55dvh] max-lg:rounded-t-card max-lg:border-t max-lg:border-border max-lg:px-4 max-lg:pb-4 max-lg:shadow-float lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100dvh-2rem-var(--selection-height,0px))]"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between bg-surface py-2">
        <h2 className="text-[15px] font-bold">コメント</h2>
        <Button variant="ghost" size="sm" className="max-md:min-h-11" onClick={onClose}>
          閉じる
        </Button>
      </div>
      {error ? (
        <p role="alert" className="font-bold text-danger">
          {error}
        </p>
      ) : null}
      {view.canComment ? (
        <CommentBox
          // Another place in the text is another comment.
          key={anchor ? `${anchor.before}${anchor.quote}` : ""}
          label="コメントを書く"
          submit="投稿する"
          people={view.people}
          pending={pending}
          focus={anchor !== null}
          above={anchor ? <Quote text={anchor.quote} /> : null}
          onSubmit={async (body, mentions) => {
            const kept = await run(
              () => commentAction({ itemId, body, mentions, ...(anchor ? { anchor } : {}) }),
              "コメントを投稿しました",
            );
            if (kept) onAnchor(null);
            return kept;
          }}
          {...(anchor ? { onCancel: () => onAnchor(null) } : {})}
        />
      ) : null}
      {open.map(draw)}
      {settled.length ? (
        <details
          className="border-t border-border pt-2"
          open={settled.some(({ id }) => id === active) || undefined}
        >
          <summary className="cursor-pointer py-1 font-bold text-muted max-md:min-h-11 max-md:content-center">
            解決済み <span className="num">{settled.length}</span>
          </summary>
          <div className="mt-2 flex flex-col gap-3">{settled.map(draw)}</div>
        </details>
      ) : null}
    </aside>
  );
}

function Quote({ text, onPress }: { text: string; onPress?: (() => void) | null }) {
  const shape =
    "line-clamp-2 w-full rounded-lg bg-surface-2 px-2.5 py-1.5 text-left text-[13px] break-words text-muted";
  return onPress ? (
    <button
      type="button"
      onClick={onPress}
      className={`${shape} cursor-pointer hover:text-text max-md:min-h-11`}
    >
      {text}
    </button>
  ) : (
    <p className={shape}>{text}</p>
  );
}

function Thread({
  itemId,
  thread,
  people,
  canComment,
  active,
  pending,
  run,
  onShow,
  onActive,
}: {
  itemId: string;
  thread: ThreadView;
  people: readonly Person[];
  canComment: boolean;
  active: boolean;
  pending: boolean;
  run: Run;
  /** null when its words are not on the page. */
  onShow: (() => void) | null;
  onActive: () => void;
}) {
  const [replying, setReplying] = useState(false);
  return (
    <article
      aria-current={active || undefined}
      aria-label={`${thread.author}のコメント`}
      className={`flex flex-col gap-2 rounded-card border p-3 ${active ? "border-primary" : "border-border"}`}
    >
      {thread.anchor ? <Quote text={thread.anchor.quote} onPress={onShow} /> : null}
      <Comment comment={thread} people={people} pending={pending} run={run} />
      {thread.replies.map((reply) => (
        <Comment key={reply.id} comment={reply} people={people} pending={pending} run={run} />
      ))}
      {thread.resolved ? <p className="num text-[12px] text-muted">{thread.resolved}</p> : null}
      {replying ? (
        <CommentBox
          label="返信を書く"
          submit="返信する"
          people={people}
          pending={pending}
          focus
          onSubmit={async (body, mentions) => {
            const kept = await run(
              () => commentAction({ itemId, threadId: thread.id, body, mentions }),
              "返信しました",
            );
            if (kept) setReplying(false);
            return kept;
          }}
          onCancel={() => setReplying(false)}
        />
      ) : canComment ? (
        <div className="-mx-1 flex flex-wrap gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="max-md:min-h-11"
            onClick={() => {
              onActive();
              setReplying(true);
            }}
          >
            返信する
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="max-md:min-h-11"
            disabled={pending}
            onClick={() =>
              void run(
                () => resolveCommentAction({ id: thread.id, resolved: !thread.resolved }),
                thread.resolved ? "未解決に戻しました" : "解決済みにしました",
              )
            }
          >
            {thread.resolved ? "未解決に戻す" : "解決済みにする"}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

function Comment({
  comment,
  people,
  pending,
  run,
}: {
  comment: CommentView;
  people: readonly Person[];
  pending: boolean;
  run: Run;
}) {
  const [mode, setMode] = useState<"edit" | "delete" | null>(null);
  if (comment.deleted) return <p className="text-muted">削除されたコメント</p>;
  if (mode === "edit")
    return (
      <CommentBox
        label="コメントの変更"
        submit="変更する"
        people={people}
        initial={comment}
        pending={pending}
        focus
        onSubmit={async (body, mentions) => {
          const kept = await run(
            () => editCommentAction({ id: comment.id, body, mentions }),
            "コメントを変更しました",
          );
          if (kept) setMode(null);
          return kept;
        }}
        onCancel={() => setMode(null)}
      />
    );
  const small =
    "cursor-pointer hover:text-text hover:underline max-md:min-h-11 max-md:min-w-11 max-md:text-right";
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-baseline gap-x-2 text-[12px] text-muted">
        <strong className="text-sm text-text">{comment.author}</strong>
        <span className="num">{comment.at}</span>
        {comment.edited ? <span>変更済み</span> : null}
        {comment.canEdit || comment.canDelete ? (
          <span className="ml-auto flex gap-2">
            {comment.canEdit ? (
              <button type="button" className={small} onClick={() => setMode("edit")}>
                変更
              </button>
            ) : null}
            {comment.canDelete ? (
              <button type="button" className={small} onClick={() => setMode("delete")}>
                削除
              </button>
            ) : null}
          </span>
        ) : null}
      </p>
      <p className="mt-0.5 leading-relaxed break-words whitespace-pre-wrap">
        <Words comment={comment} />
      </p>
      <ConfirmDialog
        open={mode === "delete"}
        title="コメントを削除しますか"
        confirmLabel="削除する"
        pending={pending}
        onCancel={() => setMode(null)}
        onConfirm={() =>
          void run(() => deleteCommentAction({ id: comment.id }), "コメントを削除しました").then(
            () => setMode(null),
          )
        }
      >
        <p className="text-sm">元に戻せません。</p>
      </ConfirmDialog>
    </div>
  );
}

/** The called names stand out. */
function Words({ comment: { body, mentions } }: { comment: CommentView }) {
  const names = mentions
    .map(({ name }) => `@${name}`)
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return body;
  return body.split(new RegExp(`(${names.join("|")})`, "u")).map((part, index) =>
    index % 2 ? (
      <strong key={index} className="text-primary-ink">
        {part}
      </strong>
    ) : (
      part
    ),
  );
}
