"use client";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { retryOwn } from "./actions";
export function Retry({ count }: { count: number }) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        disabled={pending}
        onClick={() => start(async () => setError((await retryOwn()).error))}
      >
        {pending ? "再試行中" : `止まった ${count} 件をやり直す`}
      </Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
