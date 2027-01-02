"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { linkAction, loadChoicesAction } from "./actions";
import type { CustomerTarget } from "./customer-section";
import { LibraryIcon, type LibraryRowView } from "./view";

type Choice = Pick<LibraryRowView, "id" | "kind" | "name" | "mime" | "place">;

/** A resource kept elsewhere, attached without a copy. */
export function ChooseSheet({
  target,
  added,
  onClose,
}: {
  target: CustomerTarget;
  added: readonly string[];
  onClose: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<readonly Choice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        void loadChoicesAction({ q }).then((result) => {
          if (!current) return;
          setError(result.ok ? null : result.error);
          if (result.ok) setRows(result.data);
        });
      },
      q ? 250 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q]);

  function choose(row: Choice) {
    startTransition(async () => {
      const result = await linkAction({ itemId: row.id, target });
      if (!result.ok) return setError(result.error);
      toast("資料を追加しました");
      onClose();
      router.refresh();
    });
  }

  return (
    <Sheet open onClose={onClose} title="資料を選ぶ">
      <Input
        type="search"
        aria-label="名前・説明・本文で検索"
        placeholder="名前・説明・本文で検索"
        value={q}
        maxLength={100}
        onChange={(event) => setQ(event.currentTarget.value)}
      />
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {rows ? (
        rows.length ? (
          <ul aria-label="資料" className="mt-3 divide-y divide-border">
            {rows.map((row) => {
              const done = added.includes(row.id);
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    disabled={pending || done}
                    onClick={() => choose(row)}
                    className="flex min-h-12 w-full cursor-pointer items-center gap-3 py-2 text-left text-sm hover:text-primary-ink disabled:cursor-default disabled:text-muted"
                  >
                    <LibraryIcon kind={row.kind} mime={row.mime} />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words font-bold">{row.name}</span>
                      {row.place ? (
                        <span className="block truncate text-[12px] text-muted">{row.place}</span>
                      ) : null}
                    </span>
                    {done ? <span className="shrink-0 text-[12px]">追加済み</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-muted">条件に合う資料はありません</p>
        )
      ) : error ? null : (
        <p className="mt-4 text-sm text-muted">読み込み中…</p>
      )}
    </Sheet>
  );
}
