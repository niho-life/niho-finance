"use client";

import type { getChatSettings } from "@niho-finance/db";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { formatDateTime } from "@/lib/format";
import { requestChatTestAction, stopChatAction } from "./actions";
import { CHAT_SERVICES } from "./services";

const labels = { approval: "承認の依頼", deadline: "期限", deposit: "入金", failure: "処理の失敗" };
const results = {
  pending: "試しの送信を待っています（5 分以内）",
  retrying: "届きませんでした。間隔を空けて自動で送り直します",
  sent: "試しの送信が届き、保存しました",
  failed: "試しの送信に失敗しました。送り先を確認してください",
};

export function ChatForm({ settings }: { settings: Awaited<ReturnType<typeof getChatSettings>> }) {
  const { destination, stopped, categories, lastSentAt, testResult } = settings;
  const router = useRouter();
  const [service, setService] = useState(destination?.service ?? "slack");
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const waiting = testResult === "pending";
  const saved = destination?.service === service ? destination : null;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => router.refresh(), 15000);
    return () => clearInterval(timer);
  }, [waiting, router]);

  function remove() {
    start(async () => {
      const result = await stopChatAction();
      setError(result.ok ? "" : result.error);
      if (result.ok) setConfirming(false);
    });
  }

  return (
    <form
      className="grid min-w-0 max-w-md gap-4"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        start(async () => {
          const result = await requestChatTestAction(data);
          setError(result.ok ? "" : result.error);
          if (result.ok) {
            for (const name of ["destination", "room"]) {
              const input = form.elements.namedItem(name);
              if (input instanceof HTMLInputElement) input.value = "";
            }
          }
        });
      }}
    >
      {stopped && (
        <p role="alert" className="font-bold text-danger">
          送信を止めています。送り先を確認して、試しに送ってください。
        </p>
      )}
      <dl className="grid gap-2 text-sm">
        <div className="flex flex-wrap gap-2">
          <dt className="text-muted">送り先</dt>
          <dd className="break-all">
            {destination
              ? CHAT_SERVICES[destination.service].name +
                " · …" +
                destination.suffix +
                (destination.room ? " · …" + destination.room : "")
              : "未登録"}
          </dd>
        </div>
        <div className="flex flex-wrap gap-2">
          <dt className="text-muted">最終送信</dt>
          <dd>{lastSentAt ? formatDateTime(lastSentAt) : "未送信"}</dd>
        </div>
      </dl>
      <fieldset disabled={pending || waiting} className="grid min-w-0 gap-3">
        <FormField label="サービス" htmlFor="chat-service">
          <Select
            id="chat-service"
            name="service"
            value={service}
            onChange={(event) => setService(event.target.value as typeof service)}
          >
            {Object.entries(CHAT_SERVICES).map(([key, item]) => (
              <option key={key} value={key}>
                {item.name}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          label={service === "chatwork" ? "API トークン" : "Webhook の URL"}
          htmlFor="chat-destination"
          required={!saved}
        >
          <Input
            key={service}
            id="chat-destination"
            name="destination"
            type="password"
            autoComplete="new-password"
            placeholder={saved ? "登録済み（…" + saved.suffix + "）" : undefined}
            required={!saved}
            className="min-w-0 w-full"
          />
        </FormField>
        {service === "chatwork" && (
          <FormField label="ルームの番号" htmlFor="chat-room" required={!saved}>
            <Input
              id="chat-room"
              name="room"
              inputMode="numeric"
              pattern="[1-9][0-9]*"
              placeholder={saved?.room ? "登録済み（…" + saved.room + "）" : undefined}
              required={!saved}
              className="min-w-0 w-full"
            />
          </FormField>
        )}
        <a
          href={CHAT_SERVICES[service].guide}
          target="_blank"
          rel="noreferrer"
          className="text-sm underline"
        >
          公式の手順
        </a>
        <fieldset key={testResult} className="grid min-w-0 grid-cols-2 gap-2">
          <legend className="text-xs font-bold text-muted">通知の種類</legend>
          {Object.entries(labels).map(([key, label]) => (
            <Checkbox
              key={key}
              name="category"
              value={key}
              label={label}
              defaultChecked={categories.some((item) => item === key)}
            />
          ))}
        </fieldset>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={pending || waiting}>
          試しに送って保存
        </Button>
        {(destination || stopped || waiting || testResult === "retrying") && (
          <Button
            disabled={pending}
            onClick={() => {
              setError("");
              if (destination || stopped) setConfirming(true);
              else remove();
            }}
          >
            {destination || stopped ? "送り先を削除" : "送信を取り消す"}
          </Button>
        )}
      </div>
      {error && !confirming ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : (
        <p
          role="status"
          className={testResult === "failed" ? "text-sm text-danger" : "text-sm text-muted"}
        >
          {testResult && testResult in results ? results[testResult as keyof typeof results] : ""}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title="チャットの送り先を削除しますか"
        confirmLabel="削除する"
        variant="danger"
        pending={pending}
        error={error || null}
        onCancel={() => {
          setConfirming(false);
          setError("");
        }}
        onConfirm={remove}
      >
        <p className="text-[14px]">チャットには送られなくなります。メールの通知は続きます。</p>
      </ConfirmDialog>
    </form>
  );
}
