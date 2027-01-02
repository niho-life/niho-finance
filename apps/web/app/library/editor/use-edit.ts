"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { BodySaver, type SaveState } from "@/lib/library/body-saver";
import { endEditAction, saveBodyAction, startEditAction, touchEditAction } from "../actions";
import type { BodyHandle, LibraryContent } from "./body-handle";

const FAILED = "編集を始められませんでした。もう一度試してください";

interface Session {
  key: string;
  body: LibraryContent;
  saver: BodySaver<LibraryContent>;
}

/** One person writes at a time, and what is written is kept by itself (40-library §9.2, §9.3). */
export function useLibraryEdit(id: string) {
  const handle = useRef<BodyHandle>(null);
  const last = useRef<LibraryContent | null>(null);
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
      const key = crypto.randomUUID();
      const result = await startEditAction({ id, key, takeOver }).catch(() => null);
      if (!result?.ok) return setError(result ? result.error : FAILED);
      if (!result.data.ok) return setHolder(result.data.editing);
      setHolder(null);
      setSave({ state: "saved", message: null });
      const saver = new BodySaver<LibraryContent>(result.data.seq, {
        read: () => handle.current?.read() ?? (last.current as LibraryContent),
        send: async (seq, body) => {
          const saved = await saveBodyAction({ id, key, seq, body });
          if (!saved.ok) return { outcome: "refused", message: saved.error };
          return saved.data.ok ? { outcome: "saved", seq: saved.data.seq } : { outcome: "lost" };
        },
        touch: () => touchEditAction({ id, key }),
        onState: (state, message) => setSave({ state, message }),
      });
      setSession({ key, body: result.data.body, saver });
    });
  }

  function finish() {
    if (!session) return;
    startTransition(async () => {
      if (!(await session.saver.flush())) return;
      await endEditAction({ id, key: session.key });
      startTransition(() => setSession(null));
    });
  }

  /** Leaves what could not be saved and shows the newest. */
  function leave() {
    session?.saver.dispose();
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
      if (saver.pending) event.preventDefault();
    };
    const end = () =>
      navigator.sendBeacon(`/library/${id}/end`, new Blob([JSON.stringify({ key })]));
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

  // Going to another page of the app while writing: the editor is still there at this moment.
  const open = useRef<Session | null>(null);
  useEffect(() => {
    open.current = session;
  }, [session]);
  useLayoutEffect(
    () => () => {
      const left = open.current;
      if (!left) return;
      last.current = handle.current?.read() ?? null;
      void left.saver.flush().then(() => {
        left.saver.dispose();
        return endEditAction({ id, key: left.key });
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
    change: () => session?.saver.change(),
    cancelTakeOver: () => setHolder(null),
  };
}
