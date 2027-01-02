"use client";

import type { listDocumentPresets } from "@niho-finance/db";
import { INVOICE_DOC_TYPE_LABELS, INVOICE_PAGE_URL_TOKEN } from "@niho-finance/ledger";
import { useRef, useState } from "react";
import { useSettingsForm } from "@/components/settings/settings-form";
import { Button } from "@/components/ui/button";
import { FormField, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { saveDocumentPresetAction } from "../actions";

type Presets = Awaited<ReturnType<typeof listDocumentPresets>>;
const types = [
  "quote",
  "delivery",
  "invoice",
  "receipt",
  "purchase_order",
  "payment_notice",
] as const;
const tokens = ["取引先名", "担当者名", "書類番号", "件名", "金額", "期日"];
const pageToken = INVOICE_PAGE_URL_TOKEN.slice(2, -2);

export function DocumentPresetsForm({
  presets,
  area,
  pageUrl = false,
}: {
  presets: Presets;
  area: "note" | "mail";
  pageUrl?: boolean;
}) {
  const [type, setType] = useState<keyof Presets>("invoice");
  return (
    <>
      {types.map((value) => (
        <Preset
          key={value}
          type={value}
          preset={presets[value]}
          area={area}
          current={type}
          change={setType}
          tokens={pageUrl && value === "invoice" ? [...tokens, pageToken] : tokens}
        />
      ))}
    </>
  );
}

function Preset({
  type,
  preset,
  area,
  current,
  change,
  tokens,
}: {
  type: keyof Presets;
  preset: Presets[keyof Presets];
  area: "note" | "mail";
  current: keyof Presets;
  change: (value: keyof Presets) => void;
  tokens: readonly string[];
}) {
  const toast = useToast();
  const body = useRef<HTMLTextAreaElement>(null);
  const subject = useRef<HTMLInputElement>(null);
  const activeField = useRef<"subject" | "text">("text");
  const form = useSettingsForm(saveDocumentPresetAction, {
    onSuccess: () => toast("書類の設定を保存しました"),
  });
  const title = area === "note" ? "既定の備考" : "メールの雛形";

  function insert(token: string) {
    const inBody = activeField.current === "text" || token === pageToken;
    const input = inBody ? body.current : subject.current;
    if (!input) return;
    const from = input.selectionStart ?? input.value.length;
    const to = input.selectionEnd ?? from;
    const placeholder = `{{${token}}}`;
    if (input.value.length - (to - from) + placeholder.length > input.maxLength) return;
    input.setRangeText(placeholder, from, to, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }

  return (
    <section
      hidden={current !== type}
      className={`rounded-card border border-border bg-surface p-4 ${area === "mail" ? "md:col-span-2" : ""}`}
      aria-labelledby={`preset-heading-${area}-${type}`}
    >
      <h2 id={`preset-heading-${area}-${type}`} className="mb-3 font-bold">
        {title}
      </h2>
      <div role="group" aria-label={`${title}の書類の種類`} className="mb-4 flex flex-wrap gap-1.5">
        {types.map((value) => (
          <Button
            key={value}
            size="sm"
            variant={type === value ? "primary" : "secondary"}
            aria-pressed={type === value}
            onClick={() => change(value)}
          >
            {value === "receipt" ? "領収書" : INVOICE_DOC_TYPE_LABELS[value]}
          </Button>
        ))}
      </div>
      <form {...form.props} className="grid gap-3">
        <input type="hidden" name="type" value={type} />
        {form.error ? (
          <p role="alert" className="text-sm text-danger">
            {form.error.error}
          </p>
        ) : null}
        {area === "note" ? (
          <FormField
            label="備考"
            htmlFor={`preset-note-${type}`}
            error={form.error?.fieldErrors.note}
          >
            <Textarea
              id={`preset-note-${type}`}
              name="note"
              defaultValue={preset?.note ?? ""}
              rows={3}
              maxLength={1000}
            />
          </FormField>
        ) : (
          <>
            <FormField
              label="件名"
              htmlFor={`preset-subject-${type}`}
              error={form.error?.fieldErrors.subject}
            >
              <input
                className="control w-full"
                id={`preset-subject-${type}`}
                ref={subject}
                onFocus={() => {
                  activeField.current = "subject";
                }}
                name="subject"
                defaultValue={preset?.subject ?? ""}
                maxLength={200}
                placeholder="現在の既定文を使う"
              />
            </FormField>
            <FormField
              label="本文"
              htmlFor={`preset-text-${type}`}
              error={form.error?.fieldErrors.text}
            >
              <textarea
                className="control w-full"
                id={`preset-text-${type}`}
                ref={body}
                onFocus={() => {
                  activeField.current = "text";
                }}
                name="text"
                defaultValue={preset?.text ?? ""}
                rows={5}
                maxLength={5000}
                placeholder="現在の既定文を使う"
              />
            </FormField>
            <div role="group" aria-label="差し込み" className="flex flex-wrap gap-1">
              <span className="self-center text-sm text-muted">差し込み</span>
              {tokens.map((token) => (
                <Button key={token} size="sm" onClick={() => insert(token)}>
                  {token}
                </Button>
              ))}
            </div>
          </>
        )}
        <div>
          <Button type="submit" variant="secondary" disabled={form.pending || !form.dirty}>
            保存
          </Button>
        </div>
      </form>
    </section>
  );
}
