"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { NavIcon } from "@/components/app-shell/icons";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Uploader } from "../documents/_components/uploader";

export function DepositEvidence({
  initialOpen,
  primary,
  children,
}: {
  initialOpen: boolean;
  primary?: boolean;
  children?: ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(initialOpen);
  return (
    <>
      <Button
        size="sm"
        variant={primary ? "primary" : "secondary"}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        <NavIcon name="upload" className="size-4" />
        証憑を預ける
      </Button>
      <Sheet
        open={open}
        onClose={() => {
          setOpen(false);
          router.refresh();
        }}
        title="証憑を預ける"
      >
        {open ? <Uploader stay /> : null}
        {children}
      </Sheet>
    </>
  );
}
