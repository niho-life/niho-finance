"use client";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { approveOwnAction } from "./actions";

export function Approve({ hash, digest }: { hash: string; digest: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  return (
    <>
      <Button
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              setError((await approveOwnAction(hash, digest)).error);
            } catch {
              setError("承認できませんでした。再読み込みしてください");
            }
          })
        }
      >
        {pending ? "承認中" : "承認して使い始める"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
