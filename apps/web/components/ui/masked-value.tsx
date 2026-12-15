"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "./button";

/** Pass only a masked string. The action checks access, audits, then returns the full value. */
export function MaskedValue({
  masked,
  reveal,
}: {
  masked: string;
  reveal?: () => Promise<{ ok: true; value: string } | { ok: false }>;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    function onVisibility() {
      if (!document.hidden) return;
      request.current += 1;
      setValue(null);
      setPending(false);
      setFailed(false);
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      request.current += 1;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  async function show() {
    if (!reveal || pending) return;
    const id = ++request.current;
    setPending(true);
    setFailed(false);
    try {
      const result = await reveal();
      if (id !== request.current) return;
      if (result.ok) setValue(result.value);
      else setFailed(true);
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setPending(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="[overflow-wrap:anywhere]" aria-live="polite">
        {value ?? masked}
      </span>
      {reveal ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={value === null ? show : () => setValue(null)}
        >
          {value === null ? "表示する" : "伏せる"}
        </Button>
      ) : null}
      {failed ? <span role="alert">個人情報を表示できませんでした</span> : null}
    </div>
  );
}
