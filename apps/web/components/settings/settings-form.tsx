"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import type { ActionResult } from "@/lib/action-types";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useFormSubmit } from "./inline";

const DirtyForms = createContext<((id: string, dirty: boolean) => void) | null>(null);

export function SettingsNavigation({
  children,
  close,
  closing,
  cancelClose,
}: {
  children: ReactNode;
  close?: () => void;
  closing?: boolean;
  cancelClose?: () => void;
}) {
  const router = useRouter();
  const [dirty, setDirty] = useState<string[]>([]);
  const nav = useDraftNavigation(dirty.length > 0);
  const confirmClose = closing && dirty.length > 0;
  useLayoutEffect(() => {
    if (closing && !dirty.length) close?.();
  }, [closing, dirty.length, close]);
  return (
    <DirtyForms.Provider
      value={(id, changed) =>
        setDirty((current) => {
          if (current.includes(id) === changed) return current;
          return changed ? [...current, id] : current.filter((key) => key !== id);
        })
      }
    >
      {children}
      <ConfirmDialog
        open={Boolean(nav.destination || confirmClose)}
        title="未保存の入力があります"
        confirmLabel={confirmClose ? "閉じる" : "移動する"}
        onCancel={() => {
          nav.cancelNavigation();
          cancelClose?.();
        }}
        onConfirm={() => {
          if (confirmClose) close?.();
          else if (nav.destination) router.push(nav.destination);
          nav.cancelNavigation();
        }}
      >
        <p>編集中の内容が失われます。</p>
      </ConfirmDialog>
    </DirtyForms.Provider>
  );
}

function snapshot(form: HTMLFormElement) {
  return JSON.stringify([...new FormData(form)]);
}

export function useSettingsForm<T>(
  action: (data: FormData) => Promise<ActionResult<T>>,
  options: {
    onSuccess: () => void;
    resetFields?: boolean;
    /** The `key` of a form that starts over when the stored values change. */
    formKey?: string;
  },
) {
  const ref = useRef<HTMLFormElement>(null);
  const saved = useRef<string | null>(null);
  const baseline = useRef<string | null>(null);
  const shown = useRef<HTMLFormElement | null>(null);
  const id = useId();
  const [dirty, setDirty] = useState(false);
  const [version, setVersion] = useState(0);
  const report = useContext(DirtyForms);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const now = snapshot(ref.current);
    if (shown.current !== ref.current) {
      // A form that started over shows the stored values, whatever was sent.
      shown.current = ref.current;
      baseline.current = now;
      saved.current = null;
    } else if (saved.current) {
      baseline.current = options.resetFields ? now : saved.current;
      saved.current = null;
    }
    setDirty(now !== baseline.current);
  }, [version, options.resetFields, options.formKey]);
  useLayoutEffect(() => {
    report?.(id, dirty);
  }, [report, id, dirty]);
  const form = useFormSubmit(
    async (data) => {
      const form = ref.current;
      const sent = JSON.stringify([...data]);
      const result = await action(data);
      if (result.ok) {
        if (ref.current === form) saved.current = sent;
        setVersion((v) => v + 1);
      }
      return result;
    },
    { reset: false, onSuccess: options.onSuccess },
  );
  return {
    ...form,
    dirty,
    props: {
      ref,
      onSubmit: form.onSubmit,
      onChange: () => setVersion((v) => v + 1),
      // Adding or deleting a row changes the fields without a change event.
      onClick: () => setVersion((v) => v + 1),
    },
  };
}
