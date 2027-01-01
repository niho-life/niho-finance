"use client";

import { Button } from "@/components/ui/button";

export function ShortcutButton() {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label="キーボード操作"
      className="[@media(pointer:coarse)]:hidden"
      aria-haspopup="dialog"
      title="キーボード操作"
      onClick={() => window.dispatchEvent(new Event("action-shortcuts"))}
    >
      <span aria-hidden="true">?</span>
    </Button>
  );
}
