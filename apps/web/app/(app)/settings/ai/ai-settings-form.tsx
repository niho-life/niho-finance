"use client";

import type { AiArea } from "@niho-finance/db";
import { useState, useTransition } from "react";
import { AiAreaField } from "@/components/ai/area-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { saveAiSettingsAction } from "./actions";

export function AiSettingsForm({
  available,
  areas,
  customersConfirmed,
  users,
}: {
  available: readonly AiArea[];
  areas: readonly string[];
  customersConfirmed: boolean;
  users: readonly { id: string; name: string; email: string | null; aiAccess: boolean }[];
}) {
  const toast = useToast();
  const [customers, setCustomers] = useState(areas.includes("customers"));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await saveAiSettingsAction(form);
          setError(result.ok ? null : result.error);
          if (result.ok) toast("AI との連携の設定を保存しました");
        });
      }}
    >
      <AiAreaField
        legend="閲覧範囲"
        areas={available}
        checked={areas}
        onChange={(area, checked) => {
          if (area === "customers") setCustomers(checked);
        }}
        customers={
          customers && !customersConfirmed ? (
            <Checkbox
              id="ai-customers-confirmed"
              name="customersConfirmed"
              required
              className="mb-2 ml-6 min-h-11"
              label="自社のプライバシーポリシーと、AI の会社が記録を学習に使わない契約であることを確認した"
            />
          ) : null
        }
      />
      <fieldset className="min-w-0">
        <legend className="mb-1 text-[13px] font-bold">利用者</legend>
        <div className="divide-y divide-border border-y border-border">
          {users.map((user) => (
            <Checkbox
              key={user.id}
              id={`ai-user-${user.id}`}
              name="userIds"
              value={user.id}
              defaultChecked={user.aiAccess}
              className="flex min-h-11 w-full py-2"
              label={
                <>
                  <span className="break-words">{user.name}</span>
                  {user.email ? (
                    <span className="block break-all text-[12px] text-muted">{user.email}</span>
                  ) : null}
                </>
              }
            />
          ))}
        </div>
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" aria-disabled={pending}>
          保存する
        </Button>
      </div>
    </form>
  );
}
