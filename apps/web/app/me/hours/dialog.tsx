import { useState, useRef, type ReactNode } from "react";
import type { HoursCalendar } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useModalDialog, useSubmitErrors } from "@/components/ui/modal-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Textarea, FormField } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import { hoursAction, reloadHoursAction } from "./actions";
import { payload, type Change } from "./model";

export type DialogProps = {
  data: HoursCalendar;
  reload: (latest: HoursCalendar) => void;
  close: () => void;
  done: (days: Change[]) => void;
};
export function Dialog({
  data,
  reload,
  close,
  done,
  title,
  actions,
  status,
  children,
  dirty,
  submit,
  disabled,
  saveLabel = "保存",
  onReload,
}: DialogProps & {
  onReload?: (latest: HoursCalendar) => void;
  title: ReactNode;
  actions?: ReactNode;
  /** Always visible beside the buttons. */
  status?: ReactNode;
  children: ReactNode;
  dirty: boolean;
  disabled?: boolean;
  saveLabel?: string;
  submit: () => { error: string; days?: Change[]; message?: string; after?: () => void };
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalDialog(ref, true);
  useSubmitErrors(ref, true);
  const router = useRouter();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState<(() => void) | null>(null);
  const busy = useRef(false);
  const changed = dirty || !!reason.trim();
  useDraftNavigation(changed);
  const conflict = error.includes("工数が変更されました");
  async function read() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const result = await reloadHoursAction(data.date, data.view, data.proxy?.id);
      if (!result.ok) {
        setError("工数が変更されました。" + result.error);
        return;
      }
      onReload?.(result.data);
      reload(result.data);
      setError("");
      router.refresh();
    } catch {
      setError("工数が変更されました。読み込めませんでした");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  function leave(action: () => void) {
    if (busy.current) return;
    if (changed) setConfirm(() => action);
    else action();
  }
  async function save() {
    if (busy.current || conflict) return;
    const result = submit();
    if (result.error || !result.days) {
      setError(result.error);
      return;
    }
    busy.current = true;
    setPending(true);
    try {
      const response = await hoursAction({
        days: payload(result.days),
        ...(data.proxy && { userId: data.proxy.id, reason }),
      });
      if (!response.ok) {
        setError(response.error);

        return;
      }
      done(
        result.days.map((day) => ({
          ...day,
          revision: response.data.find((r) => r.date === day.date)!.revision,
        })),
      );
      toast(result.message ?? "工数を保存しました");
      setReason("");
      setError("");
      if (result.after) result.after();
      else close();
    } catch {
      setError("保存できませんでした。もう一度試してください");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby="hours-title"
      className="m-auto h-dvh max-h-dvh w-full max-w-full overflow-hidden bg-surface text-text shadow-float [overflow-wrap:anywhere] md:h-fit md:max-h-[90dvh] md:w-[720px] md:rounded-card md:border md:border-border"
      onCancel={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          leave(close);
        }
      }}
    >
      <form
        className="flex max-h-[inherit] flex-col max-md:h-full"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <header className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-1.5 md:px-6">
          <h2 id="hours-title" className="font-bold">
            {title}
          </h2>
          {actions}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <fieldset disabled={pending} className="min-w-0 space-y-4 px-4 py-4 md:px-6">
            {children}
            {data.proxy && (
              <FormField label="代理修正の理由" htmlFor="hours-reason" required>
                <Textarea
                  id="hours-reason"
                  required
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
              </FormField>
            )}
            {error && (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-danger">
                {conflict ? "ほかの画面で変更されました" : error}
                {conflict && (
                  <Button className="min-h-11" disabled={pending} onClick={() => void read()}>
                    {pending ? "読み込み中…" : "読み直す"}
                  </Button>
                )}
              </div>
            )}
          </fieldset>
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-border px-4 py-3 md:px-6">
          <div className="mr-auto tabular-nums">{status}</div>
          <div className="flex gap-2">
            <Button className="min-h-11" disabled={pending} onClick={() => leave(close)}>
              キャンセル
            </Button>
            <Button
              className="min-h-11"
              type="submit"
              variant="primary"
              disabled={pending || disabled || conflict || (!!data.proxy && !reason.trim())}
            >
              {pending && !conflict ? "保存中…" : saveLabel}
            </Button>
          </div>
        </footer>
      </form>
      <ConfirmDialog
        open={!!confirm}
        title="未保存の変更"
        confirmLabel="変更を破棄"
        buttonClassName="min-h-11"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          confirm?.();
          setConfirm(null);
        }}
      />
    </dialog>
  );
}
