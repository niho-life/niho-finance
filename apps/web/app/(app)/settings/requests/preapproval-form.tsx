"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/form";
import { saveRequestSettingsAction } from "./actions";

export function PreapprovalForm({ enabled, canEdit }: { enabled: boolean; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="grid w-fit gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const checked = new FormData(event.currentTarget).has("preapproval");
        start(async () => {
          const result = await saveRequestSettingsAction(checked);
          setMessage(
            result.ok ? { ok: true, text: "保存しました" } : { ok: false, text: result.error },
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
