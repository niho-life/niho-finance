"use client";
import { BooksLink, useBooks } from "@/components/app-shell/books-context";
import type { LaborPaymentInput } from "@niho-finance/db";
import { formatYen, type CalendarDate } from "@niho-finance/ledger";
import type { LaborYear } from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { EntryPreview } from "../../_components/entry-preview";
import { previewRenewalAction, registerRenewalAction } from "./actions";

export function Payment({
  payment,
  year,
  version,
  period,
  posted,
  wallets,
  today,
  askDeclared,
  blocked,
}: {
  payment: LaborYear["payments"][number];
  year: number;
  version: number;
  period: number;
  posted: { id: string; date: CalendarDate; no: number; outdated: boolean } | undefined;
  wallets: { id: string; name: string }[];
  today: CalendarDate;
  /** Last year's estimate was not booked here: which account holds it? */
  askDeclared: boolean;
  /** An earlier payment has to be booked first. */
  blocked: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const books = useBooks();
  const [open, setOpen] = useState(!posted);
  const [date, setDate] = useState(posted?.date ?? today);
  const [walletId, setWallet] = useState(wallets[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [declaredIn, setDeclaredIn] = useState<"" | "1300" | "5220">("");
  const [shortage, setShortage] = useState<{ available: bigint; shortage: bigint } | null>(null);
  const [covered, setCovered] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<{
    input: LaborPaymentInput;
    data: Extract<Awaited<ReturnType<typeof previewRenewalAction>>, { ok: true }>["data"];
  } | null>(null);
  const id = `payment-${period}`;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <h3 className="font-bold">
        第 {period} 期 · {formatYen(payment.amount)} 円
        {posted && (
          <>
            {posted.outdated ? " · 前の版で登録済み" : " · 登録済み"}
            {books && (
              <>
                {" "}
                <BooksLink className="underline" href={`/entries/${posted.id}`}>
                  No.{posted.no}
                </BooksLink>
              </>
            )}
          </>
        )}
      </h3>
      {!open && !blocked && (
        <Button size="sm" onClick={() => setOpen(true)}>
          仕訳を訂正する
        </Button>
      )}
      {blocked && (
        <p className="text-sm text-muted">
          {period === 1 ? "前年度の納付の登録が先" : `第 ${period - 1} 期の登録が先`}
        </p>
      )}
      {open && !blocked && (
        <fieldset disabled={pending} className="min-w-0 space-y-2">
          <div className="grid gap-2 sm:grid-cols-3">
            <FormField htmlFor={id + "-date"} label="納付日">
              <Input
                id={id + "-date"}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value as CalendarDate)}
              />
            </FormField>
            {payment.amount > 0n && (
              <FormField htmlFor={id + "-wallet"} label="支払元">
                <Select
                  id={id + "-wallet"}
                  value={walletId}
                  onChange={(e) => setWallet(e.target.value)}
                >
                  {wallets.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            {askDeclared && (
              <FormField htmlFor={id + "-declared"} label="申告済概算保険料の計上科目" required>
                <Select
                  id={id + "-declared"}
                  value={declaredIn}
                  onChange={(e) => setDeclaredIn(e.target.value as typeof declaredIn)}
                >
                  <option value="">選択してください</option>
                  <option value="1300">前払費用</option>
                  <option value="5220">法定福利費</option>
                </Select>
              </FormField>
            )}
          </div>
          {shortage && (
            <div>
              {" "}
              <Checkbox
                label={`預り金の不足 ${formatYen(shortage.shortage)} 円を法定福利費に計上する（前年度分の残高 ${formatYen(shortage.available)} 円）`}
                checked={covered}
                onChange={(e) => {
                  setCovered(e.target.checked);
                  setError("");
                }}
              />
            </div>
          )}
          {posted && (
            <FormField htmlFor={id + "-reason"} label="訂正理由" required>
              <Input
                id={id + "-reason"}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </FormField>
          )}
          <Button
            disabled={!date || (askDeclared && !declaredIn) || Boolean(posted && !reason.trim())}
            onClick={() =>
              start(async () => {
                setError("");
                const input = {
                  year,
                  version,
                  period,
                  date,
                  walletId,
                  expensed: askDeclared ? declaredIn === "5220" : undefined,
                  coverShortage: covered,
                  ...(posted ? { replaceId: posted.id, reason } : {}),
                };
                const reply = await previewRenewalAction(input);
                if (!reply.ok) {
                  setError(reply.error);
                  return;
                }
                if (reply.data.shortage > 0n) setShortage(reply.data);
                if (!reply.data.preview) {
                  setError("預り金〔雇用保険料〕の残高が不足しています");
                  return;
                }
                setDraft({ input, data: reply.data });
              })
            }
          >
            納付の仕訳を確認する
          </Button>
        </fieldset>
      )}
      {error && !draft && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={!!draft}
        title="納付の仕訳"
        confirmLabel={posted ? "反対仕訳と新しい仕訳を登録する" : "納付の仕訳を登録する"}
        pending={pending}
        error={error}
        onCancel={() => setDraft(null)}
        onConfirm={() =>
          start(async () => {
            if (!draft) return;
            const reply = await registerRenewalAction(draft.input, draft.data.token);
            if (!reply.ok) {
              setError(reply.error);
              return;
            }
            setDraft(null);
            setOpen(false);
            toast(`仕訳を登録しました No.${reply.data}`);
            router.refresh();
          })
        }
      >
        {posted && <p>反対仕訳 · No.{posted.no}</p>}
        {draft?.data.preview && <EntryPreview entry={draft.data.preview} />}
      </ConfirmDialog>
    </div>
  );
}
