"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ActionMenu } from "@/components/ui/more-menu";
import { useToast } from "@/components/ui/toast";
import { openFolderAction, unlinkAction } from "./actions";
import { ChooseSheet } from "./choose-sheet";
import { LibrarySheets, type LibraryPanel } from "./sheets";
import { useUploads } from "./uploads";
import { libraryUrl, NameLink, Restricted, type LibraryRowView } from "./view";

export type CustomerTarget = { customerId: string } | { dealId: string };
export type CustomerLibraryRow = Pick<
  LibraryRowView,
  "id" | "kind" | "name" | "mime" | "url" | "restricted"
> & { detail: string; linkId: string | null };

const SHORT = 5;

export function CustomerLibrarySection({
  target,
  folderId,
  canAdd,
  rows,
  total,
}: {
  target: CustomerTarget;
  /** `null` until something is put here. */
  folderId: string | null;
  canAdd: boolean;
  rows: readonly CustomerLibraryRow[];
  total: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [all, setAll] = useState(false);
  const [sheet, setSheet] = useState<LibraryPanel>(null);
  const [choosing, setChoosing] = useState(false);
  const [pending, startTransition] = useTransition();
  const place = () => openFolderAction(target);
  const uploads = useUploads(place, canAdd);

  function unlink(linkId: string) {
    startTransition(async () => {
      const result = await unlinkAction({ linkId });
      if (!result.ok) return toast(result.error, { tone: "error" });
      toast("資料を外しました");
      router.refresh();
    });
  }

  return (
    <section
      {...uploads.drop}
      aria-labelledby="customer-library"
      className={`min-w-0 ${uploads.dropClass}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="customer-library" className="font-bold">
          {folderId ? (
            <Link
              href={libraryUrl(folderId)}
              className="inline-flex min-h-11 items-center gap-1 hover:text-primary-ink"
            >
              資料
              <span aria-hidden="true" className="text-muted">
                ›
              </span>
            </Link>
          ) : (
            "資料"
          )}
        </h2>
        <ActionMenu label="追加" closeOnSelect>
          {canAdd ? (
            <>
              <Button onClick={uploads.choose}>ファイルを置く</Button>
              <Button className="md:hidden" onClick={uploads.shoot}>
                撮影する
              </Button>
              <Button onClick={() => setSheet({ type: "doc" })}>文書を書く</Button>
              <Button onClick={() => setSheet({ type: "sheet" })}>表を作る</Button>
              <Button onClick={() => setSheet({ type: "link" })}>リンクを置く</Button>
            </>
          ) : null}
          <Button onClick={() => setChoosing(true)}>資料を選ぶ</Button>
        </ActionMenu>
      </div>
      {uploads.list}
      {rows.length ? (
        <ul className="divide-y divide-border">
          {(all ? rows : rows.slice(0, SHORT)).map((row) => (
            <li key={row.id} className="flex items-center gap-3 py-1">
              <div className="min-w-0 flex-1 text-sm">
                <NameLink row={row} detail={row.detail} />
              </div>
              {row.restricted ? <Restricted label={row.restricted} /> : null}
              {row.linkId ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="max-md:min-h-11"
                  aria-label={`${row.name}を外す`}
                  disabled={pending}
                  onClick={() => unlink(row.linkId!)}
                >
                  外す
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-2 text-sm text-muted">資料はまだありません</p>
      )}
      {!all && rows.length > SHORT ? (
        <Button size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => setAll(true)}>
          すべて見る（{total} 件）
        </Button>
      ) : null}
      <LibrarySheets
        sheet={sheet}
        folderId={folderId}
        place={place}
        onClose={() => setSheet(null)}
      />
      {choosing ? (
        <ChooseSheet
          target={target}
          added={rows.map(({ id }) => id)}
          onClose={() => setChoosing(false)}
        />
      ) : null}
    </section>
  );
}
