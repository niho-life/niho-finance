"use client";

import { useRouter } from "next/navigation";
import { createContext, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Sheet } from "@/components/ui/sheet";

export const ApplicationCloseGuard = createContext<
  ((state: { summary: string | null; saving: boolean }) => void) | null
>(null);

export function ApplicationSheet({ title, children }: { title: string; children: ReactNode }) {
  const router = useRouter();
  const [changes, setChanges] = useState({ summary: null as string | null, saving: false });
  const [confirm, setConfirm] = useState(false);
  const close = () => router.replace("/me/expenses", { scroll: false });
  return (
    <Sheet
      open
      wide
      title={title}
      onClose={() => {
        if (changes.saving) return;
        if (changes.summary) setConfirm(true);
        else close();
      }}
    >
      <ApplicationCloseGuard.Provider value={setChanges}>{children}</ApplicationCloseGuard.Provider>
      <ConfirmDialog
        open={confirm}
        title="入力を破棄しますか"
        confirmLabel="入力を破棄する"
        variant="danger"
        onCancel={() => setConfirm(false)}
        onConfirm={close}
      >
        {changes.summary}
      </ConfirmDialog>
    </Sheet>
  );
}
