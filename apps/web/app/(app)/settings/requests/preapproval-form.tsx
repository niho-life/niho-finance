"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { saveRequestSettingsAction } from "./actions";

export function PreapprovalForm({
  enabled,
  threshold,
  canEdit,
}: {
  enabled: boolean;
  threshold: string;
  canEdit: boolean;
}) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="grid w-fit gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const checked = values.has("preapproval");
        const minimum = values.get("threshold");
        start(async () => {
          const result = await saveRequestSettingsAction(
            checked,
            typeof minimum === "string" ? minimum : "",
          );
          setMessage(
            result.ok
              ? { ok: true, text: "保存しました" }
              : {
                  ok: false,
                  text: Object.values(result.fieldErrors).flat().join(" · ") || result.error,
                },
          );
        });
      }}
    >
      <Checkbox
        name="preapproval"
        defaultChecked={enabled}
        disabled={!canEdit || pending}
        label="事前申請を使う"
      />
      <FormField
        label="事前申請を求める金額（円）"
        htmlFor="preapproval-threshold"
        help="空欄の場合は金額の案内を出しません"
      >
        <Input
          id="preapproval-threshold"
          name="threshold"
          inputMode="numeric"
          defaultValue={threshold}
          disabled={!canEdit || pending}
        />
      </FormField>
      {canEdit ? (
        <Button type="submit" variant="primary" className="w-fit" disabled={pending}>
          保存する
        </Button>
      ) : null}
      {message ? (
        <p
          role={message.ok ? "status" : "alert"}
          className={message.ok ? "text-sm" : "text-sm text-danger"}
        >
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
