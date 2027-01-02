"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { uploadLibraryFile } from "@/lib/library/upload-client";
import { libraryUrl } from "../view";

/** 「ファイルを差し替える」: a new version of the same file. */
export function useReplace(item: { id: string; revision: number }) {
  const router = useRouter();
  const toast = useToast();
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function upload(chosen: File | undefined) {
    if (!chosen) return;
    setError(null);
    startTransition(async () => {
      const result = await uploadLibraryFile(chosen, { itemId: item.id, revision: item.revision });
      if (result.outcome === "error") return setError(result.message);
      toast("新しい版にしました");
      router.replace(libraryUrl(item.id));
      router.refresh();
    });
  }

  return {
    error,
    pending,
    menu: <Button onClick={() => picker.current?.click()}>ファイルを差し替える</Button>,
    input: (
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="差し替えるファイル"
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          upload(chosen);
        }}
      />
    ),
  };
}
