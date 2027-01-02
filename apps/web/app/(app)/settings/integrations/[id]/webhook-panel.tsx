"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { IssuedKey } from "./integration-detail";
import { webhookAction } from "./webhook-actions";

const labels: Record<string, string> = {
  "partner.created": "取引先登録",
  "partner.updated": "取引先変更",
  "customer.created": "顧客登録",
  "customer.updated": "顧客変更",
  "customer.deleted": "顧客削除",
  "customer.merged": "顧客統合",
  "customer.erased": "顧客の個人情報消去",
  "customer_record.created": "対応登録",
  "customer_record.updated": "対応変更",
  "customer_record.deleted": "対応削除",
  "customer_task.created": "予定登録",
  "customer_task.updated": "予定変更",
  "customer_task.completed": "予定完了",
  "customer_task.deleted": "予定削除",
  "deal.created": "案件登録",
  "deal.updated": "案件変更",
  "deal.stage_changed": "案件のフェーズ変更",
  "deal.deleted": "案件削除",
  "entry.posted": "仕訳登録",
  "entry.voided": "仕訳取消",
  "invoice.issued": "請求書発行",
  "invoice.voided": "請求書取消",
  "invoice.payment_recorded": "入金登録",
  "invoice.paid": "完済",
  "invoice.payment_cancelled": "入金取消",
  "payable.registered": "支払予定登録",
  "payable.paid": "支払登録",
  "attendance.closed": "勤怠締め",
  "payroll.confirmed": "給与確定",
  test: "試験送信",
};
const states: Record<string, string> = {
  waiting: "待機",
  sending: "送信中",
  sent: "完了",
  stopped: "停止",
};
const reasons: Record<string, string> = {
  blocked: "宛先制限",
  timeout: "時間超過",
  error: "通信失敗",
  excluded: "対象外",
  removed: "送信先削除",
};
const done = {
  save: "通知先を保存しました",
  rotate: "署名鍵を更新しました",
  remove: "通知先を削除しました",
  retry: "再送を受け付けました",
  test: "送信しました",
};
function resultLabel(value: string | null) {
  if (!value || value === "done") return "";
  if (value === "failed") return "処理失敗";
  return /^\d{3}$/.test(value) ? "HTTP " + value : (reasons[value] ?? "送信失敗");
}

export function WebhookPanel({
  id,
  active,
  endpoint,
  stoppedCount,
  names,
  rows,
}: {
  id: string;
  active: boolean;
  endpoint: { url: string; names: string[]; enabled: boolean } | null;
  stoppedCount: number;
  names: readonly string[];
  rows: Delivery[];
}) {
  const field = useId();
  const toast = useToast();
  const [issued, setIssued] = useState<string | null>(null);
  const [tested, setTested] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [pending, startTransition] = useTransition();
  function run(command: Parameters<typeof webhookAction>[1]) {
    setError("");
    setTested("");
    startTransition(async () => {
      const answer = await webhookAction(id, command);
      if (!answer.ok) return setError(answer.error);
      setConfirm(false);
      // Shown once: a test right after registering must not take the key off the screen.
      if (answer.data.key || command.type === "remove") setIssued(answer.data.key ?? null);
      if (answer.data.result) setTested("試験送信 " + resultLabel(answer.data.result));
      else toast(done[command.type]);
    });
  }
  return (
    <section className="mt-8 min-w-0 space-y-4" aria-labelledby={field}>
      <h2 id={field} className="text-[15px] font-bold">
        通知先
      </h2>
      <form
        key={endpoint?.url ?? "new"}
        className="flex min-w-0 max-w-2xl flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          run({ type: "save", form: new FormData(event.currentTarget) });
        }}
      >
        <FormField label="送信先URL" htmlFor={field + "-url"} required>
          <Input
            id={field + "-url"}
            name="url"
            type="url"
            autoComplete="off"
            maxLength={2048}
            required
            defaultValue={endpoint?.url}
            placeholder="https://hooks.example.co.jp/"
          />
        </FormField>
        <fieldset className="min-w-0">
          <legend className="mb-2 text-[12px] font-bold text-muted">
            通知対象（未選択時は全件）
          </legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {names.map((name) => (
              <Checkbox
                key={name}
                id={field + name}
                name="names"
                value={name}
                label={labels[name] ?? "変更"}
                defaultChecked={endpoint?.names.includes(name)}
              />
            ))}
          </div>
        </fieldset>
        <Checkbox
          key={String(endpoint?.enabled)}
          id={field + "-enabled"}
          name="enabled"
          label="送信有効"
          defaultChecked={endpoint?.enabled ?? true}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={pending}>
            {endpoint ? "保存する" : "登録する"}
          </Button>
          {endpoint && (
            <>
              <Button disabled={pending} onClick={() => run({ type: "rotate" })}>
                署名鍵を更新する
              </Button>
              <Button
                disabled={pending || !active || !endpoint.enabled}
                onClick={() => run({ type: "test" })}
              >
                試しに送る
              </Button>
              <Button disabled={pending} variant="ghost" onClick={() => setConfirm(true)}>
                削除する
              </Button>
            </>
          )}
        </div>
      </form>
      {error && !confirm && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {tested && (
        <p role="status" className="text-[13px]">
          {tested}
        </p>
      )}
      {issued && (
        <IssuedKey title="署名鍵（今回限り）" value={issued} onDone={() => setIssued(null)} />
      )}
      <ConfirmDialog
        open={confirm}
        variant="danger"
        title="通知先を削除しますか"
        confirmLabel="削除する"
        onConfirm={() => run({ type: "remove" })}
        onCancel={() => setConfirm(false)}
        pending={pending}
        error={error}
      />
      {rows.length > 0 && <h2 className="pt-4 text-[15px] font-bold">送信結果</h2>}
      {active && endpoint?.enabled && stoppedCount > 0 && (
        <Button size="sm" disabled={pending} onClick={() => run({ type: "retry" })}>
          止まった {stoppedCount} 件を送り直す
        </Button>
      )}
      <DeliveryRows rows={rows} />{" "}
    </section>
  );
}
type Delivery = {
  id: string;
  date: string;
  name: string;
  state: string;
  result: string | null;
  attempts: number;
};
export function DeliveryRows({ rows }: { rows: Delivery[] }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-[13px]">
          <span className="num">{row.date}</span>
          <span className="font-bold">{labels[row.name] ?? "変更"}</span>
          <span>
            {states[row.state]} {resultLabel(row.result)}
          </span>
          <span>試行 {row.attempts} 回</span>
        </li>
      ))}
    </ul>
  );
}
