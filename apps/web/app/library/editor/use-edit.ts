"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { BodySaver, type SaveState } from "@/lib/library/body-saver";
import { endEditAction, saveBodyAction, startEditAction, touchEditAction } from "../actions";
import type { BodyHandle, LibraryContent } from "./body-handle";

const FAILED = "編集を始められませんでした。もう一度試してください";

interface Session {
  key: string;
  actorId: string;
  seq: number;
  body: LibraryContent;
  saver: BodySaver<LibraryContent>;
}

// Kept only in this tab's application memory. A draft is shown only after the server
// confirms the same actor can edit the item again.
const drafts = new Map<string, Omit<Session, "saver">>();
const closing = new Map<string, Promise<void>>();

/** One person writes at a time, and what is written is kept by itself (40-library §9.2, §9.3). */
export function useLibraryEdit(id: string) {
  const handle = useRef<BodyHandle>(null);
  const open = useRef<Session | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [save, setSave] = useState<{ state: SaveState; message: string | null }>({
    state: "saved",
    message: null,
  });
  /** Who is writing now, when it is someone else. */
  const [holder, setHolder] = useState<{ name: string; mine: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function start(takeOver = false) {
    setError(null);
    startTransition(async () => {
      await closing.get(id);
      const draft = drafts.get(id);
      const key = draft?.key ?? crypto.randomUUID();
      const result = await startEditAction({ id, key, takeOver }).catch(() => null);
      if (!result?.ok) return setError(result ? result.error : FAILED);
      const recovered = draft?.actorId === result.data.actorId ? draft : undefined;
      if (!result.data.ok && !recovered) return setHolder(result.data.editing);
      setHolder(null);
      if (draft && !recovered) drafts.delete(id);
      const initial = result.data.ok ? result.data : recovered!;
      const conflict = !!recovered && (!result.data.ok || recovered.seq !== initial.seq);
      setSave({ state: conflict ? "lost" : "saved", message: null });
      const saver = new BodySaver<LibraryContent>(initial.seq, {
        read: () =>
          open.current === current ? (handle.current?.read() ?? current.body) : current.body,
        send: async (seq, body) => {
          const saved = await saveBodyAction({ id, key, seq, body });
          if (!saved.ok) return { outcome: "refused", message: saved.error };
          if (!saved.data.ok) return { outcome: "lost" };
          current.seq = saved.data.seq;
          const remaining = drafts.get(id);
          if (remaining?.key === key) {
            if (JSON.stringify(remaining.body) === JSON.stringify(body)) drafts.delete(id);
            else remaining.seq = current.seq;
          }
          return { outcome: "saved", seq: saved.data.seq };
        },
        touch: () => touchEditAction({ id, key }),
        onState: (state, message) => setSave({ state, message }),
      });
      const current: Session = {
        key,
        actorId: result.data.actorId,
        seq: initial.seq,
        body: recovered?.body ?? initial.body,
        saver,
      };
      open.current = current;
      setSession(current);
      if (recovered && !conflict) saver.change();
    });
  }

  function finish() {
    if (!session) return;
    startTransition(async () => {
      if (!(await session.saver.flush())) return;
      await endEditAction({ id, key: session.key });
      open.current = null;
      startTransition(() => setSession(null));
    });
  }

  /** Leaves what could not be saved and shows the newest. */
  function leave() {
    session?.saver.dispose();
    if (session) void endEditAction({ id, key: session.key }).catch(() => undefined);
    open.current = null;
    drafts.delete(id);
    setSession(null);
  }

  useEffect(() => {
    if (!session) return;
    const { saver, key } = session;
    const use = () => saver.use();
    const flush = () => void saver.flush();
    const hide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const stay = (event: BeforeUnloadEvent) => {
      if (saver.pending || drafts.get(id)?.key === key) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const end = () => {
      if (!saver.pending && drafts.get(id)?.key !== key)
        navigator.sendBeacon(`/library/${id}/end`, new Blob([JSON.stringify({ key })]));
    };
    // The browser kept this page for "back": its editing has ended, so it opens the newest again.
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (saver.pending) flush();
      else window.location.reload();
    };
    window.addEventListener("keydown", use);
    window.addEventListener("pointerdown", use);
    window.addEventListener("online", flush);
    window.addEventListener("beforeunload", stay);
    window.addEventListener("pagehide", end);
    window.addEventListener("pageshow", back);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("keydown", use);
      window.removeEventListener("pointerdown", use);
      window.removeEventListener("online", flush);
      window.removeEventListener("beforeunload", stay);
      window.removeEventListener("pagehide", end);
      window.removeEventListener("pageshow", back);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [id, session]);

  // Keep the last change until the server acknowledges it, including during navigation.
  useLayoutEffect(
    () => () => {
      const left = open.current;
      if (!left) return;
      open.current = null;
      const finished = (async () => {
        try {
          if (await left.saver.flush()) await endEditAction({ id, key: left.key });
        } finally {
          left.saver.dispose();
        }
      })().catch(() => undefined);
      closing.set(id, finished);
      void finished.then(() => {
        if (closing.get(id) === finished) closing.delete(id);
      });
    },
    [id],
  );

  return {
    handle,
    session,
    save,
    holder,
    error,
    pending,
    start,
    finish,
    leave,
    change: () => {
      const current = open.current;
      if (!current) return;
      current.body = handle.current?.read() ?? current.body;
      drafts.set(id, {
        key: current.key,
        actorId: current.actorId,
        seq: current.seq,
        body: current.body,
      });
      current.saver.change();
    },
    cancelTakeOver: () => setHolder(null),
  };
}
