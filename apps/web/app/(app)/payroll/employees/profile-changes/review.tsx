"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { acceptProfileChangeAction, readProfileChangeAction } from "./actions";

type Detail = Extract<Awaited<ReturnType<typeof readProfileChangeAction>>, { ok: true }>["data"];

export function ReviewProfileChange({ id, name }: { id: string; name: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const lines =
    detail?.kind === "bank"
      ? [
          detail.bankName,
          detail.bankBranch,
          detail.bankType === "ordinary" ? "普通" : "当座",
          detail.bankNumber,
          detail.bankHolder,
        ]
      : detail?.kind === "address"
        ? [detail.postalCode, detail.municipality, detail.street]
        : detail
          ? [detail.name]
          : [];
  return (
    <>
      <Button
        size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await readProfileChangeAction(id);
            if (result.ok) setDetail(result.data);
            else toast(result.error, { tone: "error" });
          })
        }
      >
        変更届を確認する
      </Button>
      <Sheet
        open={detail !== null}
        onClose={() => {
          if (!pending) setDetail(null);
        }}
        title={`${name}の変更届`}
      >
        <ul className="mb-4 space-y-1">
          {lines.filter(Boolean).map((line, i) => (
            <li key={i} className="break-words">
              {line}
            </li>
          ))}
        </ul>
        <Button
          variant="primary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const result = await acceptProfileChangeAction(id);
              if (!result.ok) {
                toast(result.error, { tone: "error" });
                return;
              }
              setDetail(null);
              toast("台帳に反映しました");
            })
          }
        >
          台帳に反映する
        </Button>
      </Sheet>
    </>
  );
}
