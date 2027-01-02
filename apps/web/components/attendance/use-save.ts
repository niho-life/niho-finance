"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";

export function useSave() {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const busy = useRef(false);
  const toast = useToast();
  const router = useRouter();
  function save(
    action: () => Promise<ActionResult<string>>,
    onSuccess?: (data: string) => string | void,
  ) {
    if (busy.current) return;
    busy.current = true;
    setError("");
    start(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          setError(result.error);
          return;
        }
        toast(onSuccess?.(result.data) ?? result.data);
        router.refresh();
      } catch {
        setError("記録できませんでした。もう一度押してください");
      } finally {
        busy.current = false;
      }
    });
  }
  return { save, pending, error };
}
