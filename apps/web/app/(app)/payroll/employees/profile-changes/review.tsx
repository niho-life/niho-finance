"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import {
  acceptProfileChangeAction,
  readProfileChangeAction,
  returnProfileChangeAction,
} from "./actions";

type Detail = Extract<Awaited<ReturnType<typeof readProfileChangeAction>>, { ok: true }>["data"];

export function ReviewProfileChange({ id, name }: { id: string; name: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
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
          if (!pending) {
            setDetail(null);
            setReturning(false);
            setReason("");
          }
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
        {returning ? (
          <div className="space-y-3">
            <FormField label="差し戻す理由" htmlFor={`profile-return-${id}`} required>
              <Input
                id={`profile-return-${id}`}
                value={reason}
                maxLength={400}
                onChange={(event) => setReason(event.currentTarget.value)}
              />
            </FormField>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={pending || !reason.trim()}
                onClick={() =>
                  start(async () => {
                    const result = await returnProfileChangeAction(id, reason);
                    if (!result.ok) {
                      toast(result.error, { tone: "error" });
                      return;
                    }
                    setDetail(null);
                    setReturning(false);
                    setReason("");
                    toast("変更点と理由を本人に送りました");
                  })
                }
              >
                本人に差し戻す
              </Button>
              <Button disabled={pending} onClick={() => setReturning(false)}>
                戻る
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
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
            <Button
              disabled={pending}
              onClick={() => {
                setReason("");
                setReturning(true);
              }}
            >
              本人に差し戻す
            </Button>
          </div>
        )}
      </Sheet>
    </>
  );
}
