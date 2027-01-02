"use client";

import type { WorkflowCommand } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { changeRequestAction, reassignRequestAction } from "./actions";

type Refusal = "return" | "reject";
const REFUSALS = {
  return: { open: "差し戻す", confirm: "差し戻す", done: "差し戻しました" },
  reject: { open: "却下する", confirm: "却下する", done: "却下しました" },
} as const;

/** Takes an unsent draft off the list. */
export function DiscardDraft({
  id,
  revision,
  back,
}: {
  id: string;
  revision: number;
  back: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <Button
        variant="ghost"
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        破棄
      </Button>
      <ConfirmDialog
        open={open}
        title="下書きを破棄します"
        confirmLabel="破棄"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          start(async () => {
            const result = await changeRequestAction(id, revision, "cancel", "");
            if (!result.ok) {
              setError(result.error);
              return;
            }
            toast("下書きを破棄しました");
            router.push(back);
            router.refresh();
          })
        }
      >
        一覧から外れ、元に戻せません。
      </ConfirmDialog>
    </>
  );
}

/** What the signed-in person can do with a request that has been handed in. */
export function RequestDecision({
  id,
  revision,
  can,
  approvers,
  done,
}: {
  id: string;
  revision: number;
  can: { decide: boolean; withdraw: boolean; reassign: boolean };
  /** Who the current step can be handed to. */
  approvers: readonly { id: string; name: string }[];
  /** Where an approver goes next, when they came from 要対応. */
  done?: string;
}) {
  const prefix = useId();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [reassigning, setReassigning] = useState(false);
  const [error, setError] = useState("");

  function change(command: WorkflowCommand, message: string, reason = "") {
    start(async () => {
      setError("");
      const result = await changeRequestAction(id, revision, command, reason);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast(message);
      setRefusal(null);
      setWithdrawing(false);
      if (done && command !== "withdraw") router.push(done);
      router.refresh();
    });
  }

  if (!can.decide && !can.withdraw && !can.reassign) return null;
  return (
    <div className="grid max-w-xl gap-3">
      {refusal ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const reason = new FormData(event.currentTarget).get("reason");
            change(refusal, REFUSALS[refusal].done, typeof reason === "string" ? reason : "");
          }}
        >
          <FormField
            label={refusal === "return" ? "差戻しの理由" : "却下の理由"}
            htmlFor={`${prefix}-reason`}
            required
          >
            <Textarea
              key={refusal}
              id={`${prefix}-reason`}
              name="reason"
              maxLength={500}
              required
              autoFocus
            />
          </FormField>
          {error ? (
            <p role="alert" className="text-sm font-bold text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant={refusal === "reject" ? "danger" : "primary"}
              disabled={pending}
              className="max-md:min-h-11"
            >
              {REFUSALS[refusal].confirm}
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              className="max-md:min-h-11"
              onClick={() => {
                setRefusal(null);
                setError("");
              }}
            >
              戻る
            </Button>
          </div>
        </form>
      ) : (
        <>
          {error && !withdrawing && !reassigning ? (
            <p role="alert" className="text-sm font-bold text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {can.decide ? (
              <>
                <Button
                  variant="primary"
                  disabled={pending}
                  className="max-md:min-h-11"
                  onClick={() => change("approve", "承認しました")}
                >
                  承認する
                </Button>
                {(["return", "reject"] as const).map((command) => (
                  <Button
                    key={command}
                    disabled={pending}
                    className="max-md:min-h-11"
                    onClick={() => {
                      setError("");
                      setRefusal(command);
                    }}
                  >
                    {REFUSALS[command].open}
                  </Button>
                ))}
              </>
            ) : null}
            {can.withdraw ? (
              <Button
                disabled={pending}
                className="max-md:min-h-11"
                onClick={() => {
                  setError("");
                  setWithdrawing(true);
                }}
              >
                申請を取り下げる
              </Button>
            ) : null}
            {can.reassign ? (
              <Button
                variant="ghost"
                disabled={pending}
                className="max-md:min-h-11"
                onClick={() => {
                  setError("");
                  setReassigning(true);
                }}
              >
                承認者を変える
              </Button>
            ) : null}
          </div>
        </>
      )}
      <ConfirmDialog
        open={withdrawing}
        title="申請の取り下げ"
        confirmLabel="取り下げる"
        pending={pending}
        error={error}
        onCancel={() => setWithdrawing(false)}
        onConfirm={() => change("withdraw", "下書きに戻しました")}
      >
        下書きに戻ります。済んだ承認は、出し直すと最初からになります。
      </ConfirmDialog>
      <Sheet open={reassigning} onClose={() => setReassigning(false)} title="承認者の変更">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            start(async () => {
              setError("");
              const result = await reassignRequestAction(
                id,
                revision,
                data.get("approverId") as string,
                data.get("reason") as string,
              );
              if (!result.ok) {
                setError(result.error);
                return;
              }
              toast("承認者を変えました");
              setReassigning(false);
              router.refresh();
            });
          }}
        >
          <FormField label="承認者" htmlFor={`${prefix}-approver`} required>
            <Select id={`${prefix}-approver`} name="approverId" required defaultValue="">
              <option value="" disabled>
                選択してください
              </option>
              {approvers.map(({ id: approverId, name }) => (
                <option key={approverId} value={approverId}>
                  {name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="理由" htmlFor={`${prefix}-reassign-reason`}>
            <Textarea id={`${prefix}-reassign-reason`} name="reason" maxLength={500} />
          </FormField>
          {error ? (
            <p role="alert" className="text-sm font-bold text-danger">
              {error}
            </p>
          ) : null}
          <div>
            <Button type="submit" variant="primary" disabled={pending} className="max-md:min-h-11">
              変更する
            </Button>
          </div>
        </form>
      </Sheet>
    </div>
  );
}
