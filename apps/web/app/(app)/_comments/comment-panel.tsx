"use client";

import type { BookCommentTarget, BookCommentThread } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { formatDateTime } from "@/lib/format";

type Editor = { threadId?: string };

export function CommentPanel({
  subject,
  threads,
  replyTo,
  canResolve,
  compact = false,
}: {
  subject: BookCommentTarget;
  threads: BookCommentThread[];
  replyTo?: string | undefined;
  canResolve: boolean;
  compact?: boolean;
}) {
  const replyThread = threads.find((thread) => thread.id === replyTo && !thread.resolved);
  const router = useRouter();
  const toast = useToast();
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(!compact || Boolean(replyThread));
  const [editor, setEditor] = useState<Editor | null>(
    replyThread ? { threadId: replyThread.id } : null,
  );
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (editor) input.current?.focus();
  }, [editor]);

  function begin(next: Editor) {
    setExpanded(true);
    setBody("");
    setError(null);
    setEditor(next);
  }

  function send(threadId: string | undefined, resolve = false) {
    const path = resolve ? "/api/comments/resolve" : "/api/comments";
    setError(null);
    startTransition(async () => {
      try {
        const response = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subject, threadId, ...(resolve ? {} : { body }) }),
        });
        if (!response.ok) {
          const payload: unknown = await response.json().catch(() => null);
          const detail =
            payload &&
            typeof payload === "object" &&
            "error" in payload &&
            typeof payload.error === "string"
              ? payload.error
              : "コメントの操作を完了できませんでした";
          setError(detail);
          return;
        }
        setEditor(null);
        setBody("");
        toast(
          resolve ? "解決済みにしました" : threadId ? "返信しました" : "コメントを投稿しました",
        );
        router.refresh();
      } catch {
        setError("コメントの操作を完了できませんでした。もう一度お試しください。");
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editor && body.trim()) send(editor.threadId);
  }

  const count = threads.reduce((total, thread) => total + thread.posts.length, 0);
  const form = editor ? (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={submit}>
      <label className="text-sm font-semibold" htmlFor={`${id}-body`}>
        {editor.threadId ? "返信を書く" : "コメントを書く"}
      </label>
      <textarea
        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
        ref={input}
        id={`${id}-body`}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        maxLength={2000}
        rows={3}
        required
        disabled={pending}
      />
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => {
            setEditor(null);
            setError(null);
          }}
        >
          キャンセル
        </Button>
        <Button variant="primary" size="sm" type="submit" disabled={pending || !body.trim()}>
          {editor.threadId ? "返信する" : "投稿する"}
        </Button>
      </div>
    </form>
  ) : null;

  if (compact && !expanded) {
    return count > 0 ? (
      <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
        コメント {count}
      </Button>
    ) : (
      <details className="text-sm">
        <summary className="cursor-pointer py-1 text-muted">操作</summary>
        <Button variant="ghost" size="sm" onClick={() => begin({})}>
          コメントを書く
        </Button>
      </details>
    );
  }

  return (
    <section aria-label="コメント" className="min-w-0 border-t border-border pt-3">
      {threads.length > 0 ? <h2 className="mb-2 text-sm font-bold">コメント</h2> : null}
      {threads.map((thread) => (
        <article key={thread.id} className="mb-3 space-y-2 border-b border-border pb-3">
          <p className="text-xs text-muted">{thread.resolved ? "解決済み" : "未解決"}</p>
          <ul className="space-y-2">
            {thread.posts.map((post) => (
              <li key={post.id}>
                <p className="flex flex-wrap gap-x-2 text-xs text-muted">
                  <strong className="text-text">{post.name}</strong>
                  <time dateTime={post.publishedAt}>
                    {formatDateTime(new Date(post.publishedAt))}
                  </time>
                </p>
                <p className="mt-0.5 text-sm break-words whitespace-pre-wrap">{post.body}</p>
              </li>
            ))}
          </ul>
          {editor?.threadId === thread.id ? (
            form
          ) : !thread.resolved ? (
            <div className="flex flex-wrap gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => begin({ threadId: thread.id })}
                disabled={pending}
              >
                返信する
              </Button>
              {canResolve ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => send(thread.id, true)}
                  disabled={pending}
                >
                  解決済みにする
                </Button>
              ) : null}
            </div>
          ) : null}
        </article>
      ))}
      {error ? (
        <p role="alert" className="mb-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {editor && !editor.threadId ? form : null}
      {!editor ? (
        <Button variant="ghost" size="sm" onClick={() => begin({})} disabled={pending}>
          {threads.length ? "新しいコメントを書く" : "コメントを書く"}
        </Button>
      ) : null}
    </section>
  );
}
