"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { purgeAction, restoreAction } from "../actions";
import { LibraryIcon, type LibraryKind } from "../view";

const COLUMNS = {
  columns: "minmax(0,1fr) 13rem auto",
  mobileColumns: "minmax(0,1fr) auto",
};

interface TrashRow {
  id: string;
  kind: LibraryKind;
  name: string;
  mime: string | null;
  /** How many went in with the folder. */
  inside: number;
  deleted: string;
}

export function TrashList({ rows, owner }: { rows: readonly TrashRow[]; owner: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [widens, setWidens] = useState<{ row: TrashRow; names: string[] } | null>(null);
  const [purging, setPurging] = useState<TrashRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function restore(row: TrashRow, confirmed: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await restoreAction({ ids: [row.id], confirmed });
      if (!result.ok && "widens" in result) return setWidens({ row, names: result.widens });
      setWidens(null);
      if (!result.ok) return toast(result.error);
      toast(`「${row.name}」を戻しました`);
      router.refresh();
    });
  }

  function purge() {
    if (!purging) return;
    startTransition(async () => {
      const result = await purgeAction({ ids: [purging.id] });
      if (!result.ok) return setError(result.error);
      setPurging(null);
      toast("完全に消しました");
      router.refresh();
    });
  }

  return (
    <>
      <Table label="ゴミ箱">
        <TableHead {...COLUMNS}>
          <Th>名前</Th>
          <Th>入れた日時</Th>
          <Th />
        </TableHead>
        {rows.map((row) => (
          <TableRow key={row.id} {...COLUMNS}>
            <Td>
              <span className="flex items-center gap-3">
                <LibraryIcon kind={row.kind} mime={row.mime} />
                <span className="min-w-0 break-words font-bold">{row.name}</span>
                {row.inside ? (
                  <span className="num whitespace-nowrap text-[12px] text-muted">
                    中に {row.inside} 件
                  </span>
                ) : null}
              </span>
            </Td>
            <Td sm="full" className="num text-[13px] text-muted max-md:order-last">
              {row.deleted}
            </Td>
            <Td className="flex justify-end gap-1">
              <Button
                size="sm"
                className="max-md:min-h-11"
                disabled={pending}
                onClick={() => restore(row, false)}
              >
                戻す
              </Button>
              {owner ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="max-md:min-h-11"
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    setPurging(row);
                  }}
                >
                  完全に消す
                </Button>
              ) : null}
            </Td>
          </TableRow>
        ))}
      </Table>
      <ConfirmDialog
        open={widens !== null}
        title={`${widens?.names.length ?? 0} 人が新しく閲覧できるようになります`}
        confirmLabel="戻す"
        pending={pending}
        onConfirm={() => widens && restore(widens.row, true)}
        onCancel={() => setWidens(null)}
      >
        <p>{widens?.names.join("、")}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={purging !== null}
        title={`「${purging?.name ?? ""}」を完全に消しますか`}
        confirmLabel="完全に消す"
        variant="danger"
        pending={pending}
        error={error}
        onConfirm={purge}
        onCancel={() => setPurging(null)}
      >
        <p>
          前の版{purging?.inside ? `と、中の ${purging.inside} 件` : ""}
          も消えます。元に戻せません。
        </p>
      </ConfirmDialog>
    </>
  );
}
