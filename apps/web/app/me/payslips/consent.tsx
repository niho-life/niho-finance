"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setConsentAction } from "./actions";

export function PayslipConsent({ consent }: { consent: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function changeConsent() {
    start(async () => {
      const result = await setConsentAction(!consent);
      setError(result.ok ? null : result.error);
    });
  }
  return (
    <div className="space-y-3">
      {!consent ? (
        <>
          <p>給与・賞与の明細と源泉徴収票を本人の画面に PDF で掲載します。</p>
          <p>
            公開時はメールでお知らせします。交付方法の変更や紙でのお受け取りは経理に相談できます。
          </p>
        </>
      ) : null}
      <Button
        variant={consent ? "secondary" : "primary"}
        onClick={changeConsent}
        disabled={pending}
      >
        {consent ? "電子で受け取る同意を取り消す" : "電子で受け取ることに同意"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
