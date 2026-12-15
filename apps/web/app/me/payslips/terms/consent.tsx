"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setNoticeConsentAction } from "./actions";

export function NoticeConsent({ consent }: { consent: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  return (
    <div className="grid justify-items-start gap-2 text-sm">
      <p>
        {consent
          ? "今後発行される通知書をPDFで受け取ります。"
          : "電子交付を希望すると、今後発行される通知書をPDFで受け取れます。"}
      </p>
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await setNoticeConsentAction(!consent);
            setError(result.ok ? "" : result.error);
          })
        }
      >
        {consent ? "今後は紙で受け取る" : "電子交付を希望する"}
      </Button>
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
