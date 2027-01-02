"use client";

import type { ContractDecision } from "@niho-finance/db";
import type { ContractRenewal } from "@niho-finance/db/contract-rules";
import type { CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Input } from "@/components/ui/form";
import { ActionMenu } from "@/components/ui/more-menu";
import { useToast } from "@/components/ui/toast";
import { decideContractAction, removeContractAction, restoreContractAction } from "./actions";

type Dialog = "extend" | "end" | "remove";
const ITEM =
  "flex min-h-11 w-full items-center justify-start px-0! text-sm font-bold text-text! hover:bg-transparent! hover:text-primary-ink!";

/** What can be done with a contract: its review first, then the rest in 「その他」. */
export function ContractActions({
  id,
  revision,
  renewal,
  review,
  ended,
  periodEnd,
  nextEnd,
  can,
  done,
}: {
  id: string;
  revision: number;
  renewal: ContractRenewal;
  /** 確認待ち: the review is the main action of the page. */
  review: boolean;
  /** An end day is set. */
  ended: boolean;
  /** The first value of 「終わる日」. */
  periodEnd: CalendarDate;
  /** The first value of the new 「終わり」. */
  nextEnd: CalendarDate;
  can: { edit: boolean; decide: boolean; remove: boolean; restore: boolean };
  /** Where to go after the review, when it was opened from 要対応. */
  done?: string;
}) {
  const field = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [day, setDay] = useState("");
  const [error, setError] = useState("");

  function run(
    action: () => Promise<{ ok: true } | { ok: false; error: string }>,
    message: string,
    next?: string,
  ) {
    start(async () => {
      setError("");
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast(message);
      setDialog(null);
      if (next) router.push(next);
      router.refresh();
    });
  }
  const decide = (decision: ContractDecision, message: string) =>
    run(() => decideContractAction(id, revision, decision), message, review ? done : undefined);
  function open(kind: Dialog, value = "") {
    setError("");
    setDay(value);
    setDialog(kind);
  }

  if (can.restore)
    return (
      <Button
        disabled={pending}
        className="max-md:min-h-11"
        onClick={() => run(() => restoreContractAction(id, revision), "契約を元に戻しました")}
      >
        元に戻す
      </Button>
    );

  const extend = can.decide && renewal === "none" && !ended;
  const end = can.decide && !ended;
  const reopen = can.decide && ended;
  const main = "max-md:min-h-11";
  const menu = [
    extend && !review ? (
      <Button key="extend" variant="ghost" className={ITEM} onClick={() => open("extend", nextEnd)}>
        期間を延ばす
      </Button>
    ) : null,
    end && !review ? (
      <Button key="end" variant="ghost" className={ITEM} onClick={() => open("end", periodEnd)}>
        契約を終わる
      </Button>
    ) : null,
    reopen ? (
      <Button
        key="reopen"
        variant="ghost"
        className={ITEM}
        disabled={pending}
        onClick={() => decide({ type: "reopen" }, "終わりを取り消しました")}
      >
        終わりを取り消す
      </Button>
    ) : null,
    can.remove ? (
      <Button key="remove" variant="ghost" className={ITEM} onClick={() => open("remove")}>
        削除する
      </Button>
    ) : null,
  ].filter(Boolean);

  return (
    <>
      {review && can.decide ? (
        <>
          {renewal === "auto" ? (
            <Button
              variant="primary"
              disabled={pending}
              className={main}
              onClick={() => decide({ type: "continue" }, "続けることを確認しました")}
            >
              続ける
            </Button>
          ) : null}
          {extend ? (
            <Button variant="primary" className={main} onClick={() => open("extend", nextEnd)}>
              期間を延ばす
            </Button>
          ) : null}
          <Button className={main} onClick={() => open("end", periodEnd)}>
            契約を終わる
          </Button>
        </>
      ) : null}
      {can.edit ? (
        <ButtonLink
          href={`/contracts/${id}?edit=yes`}
          variant={review ? "ghost" : "secondary"}
          className={main}
        >
          変更
        </ButtonLink>
      ) : null}
      {menu.length ? (
        <ActionMenu label="その他" variant={review ? "ghost" : "secondary"} closeOnSelect>
          {menu}
        </ActionMenu>
      ) : null}
      {error && !dialog ? (
        <p role="alert" className="w-full text-sm font-bold text-danger">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={dialog === "extend" || dialog === "end"}
        title={dialog === "extend" ? "期間の延長" : "契約の終わり"}
        confirmLabel={dialog === "extend" ? "延ばす" : "終わる日を登録"}
        pending={pending}
        confirmDisabled={!day}
        error={error}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          dialog === "extend"
            ? decide({ type: "extend", endsOn: day }, "期間を延ばしました")
            : decide({ type: "end", endedOn: day }, "終わる日を登録しました")
        }
      >
        <FormField
          label={dialog === "extend" ? "新しい終わり" : "終わる日"}
          htmlFor={`${field}-day`}
          required
        >
          <Input
            id={`${field}-day`}
            type="date"
            value={day}
            onChange={(event) => setDay(event.currentTarget.value)}
            className="max-md:min-h-11"
          />
        </FormField>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === "remove"}
        title="契約の削除"
        confirmLabel="削除する"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          run(() => removeContractAction(id, revision), "契約を削除しました", "/contracts")
        }
      >
        ファイルは証憑に残ります。
      </ConfirmDialog>
    </>
  );
}
