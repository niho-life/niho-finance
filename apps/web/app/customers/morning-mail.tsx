"use client";
import { Switch } from "@/components/ui/switch";
import { useRowStatus, SaveStatus } from "@/components/settings/inline";
import { customerMailAction } from "./actions";

export function MorningMail({ enabled }: { enabled: boolean }) {
  const { pending, track, status } = useRowStatus();
  return (
    <div className="flex items-center justify-between gap-2 min-h-11 text-sm font-bold">
      朝のメール
      <Switch
        checked={enabled}
        label="朝のメール"
        disabled={pending}
        onCheckedChange={(value) => void track(() => customerMailAction(value))}
      />
      {status.state === "error" && <SaveStatus status={status} asCell={false} />}
    </div>
  );
}
