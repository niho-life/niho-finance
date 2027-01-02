"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { recordOtherDeliveryAction } from "../actions";

export function MailReturn({
  notice,
  id,
  receipt = false,
  children,
}: {
  notice: { title: string; detail: string };
  id: string;
  receipt?: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
      <p className="min-w-0 break-words">
        <strong>{notice.title}</strong> · {notice.detail}
      </p>
      {children}
      <Button
        className="min-h-11"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await recordOtherDeliveryAction(id, receipt);
            if (!result.ok) return toast(result.error);
            router.refresh();
          })
        }
      >
        別の方法で渡したと記録する
      </Button>
    </div>
  );
}
