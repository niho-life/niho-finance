"use client";

import { useState } from "react";
import { useSettingsForm } from "@/components/settings/settings-form";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";

export function ElectronicBooksNoticeForm({
  action,
  filedOn,
  optedOut,
}: {
  action: (form: FormData) => Promise<ActionResult>;
  filedOn: string | null;
  optedOut: boolean;
}) {
  const [status, setStatus] = useState(filedOn ? "filed" : optedOut ? "opted-out" : "pending");
  const toast = useToast();
  const { props, pending, error, dirty } = useSettingsForm(action, {
    onSuccess: () => toast("届出の状態を保存しました"),
  });
  return (
    <section
      id="electronic-books-notice"
      className="mt-5 rounded-card border border-border bg-surface p-5"
    >
      <h2 className="flex items-center gap-1 text-base font-extrabold">
        優良な電子帳簿の届出
        <InfoButton label="優良な電子帳簿の届出">
          適用を受ける期の法定申告期限までに提出します。
        </InfoButton>
      </h2>
      <form key={`${filedOn}-${optedOut}`} {...props} className="mt-3 max-w-xl space-y-3">
        <FormField label="届出の状態" htmlFor="electronic-books-notice-state">
          <Select
            id="electronic-books-notice-state"
            name="status"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="pending">未提出</option>
            <option value="filed">提出済み</option>
            <option value="opted-out">出さない</option>
          </Select>
        </FormField>
        {status === "filed" ? (
          <FormField
            label="提出日"
            htmlFor="electronic-books-notice-date"
            required
            error={error?.fieldErrors.filedOn}
          >
            <Input
              id="electronic-books-notice-date"
              type="date"
              name="filedOn"
              defaultValue={filedOn ?? ""}
              required
            />
          </FormField>
        ) : null}
        {error && !error.fieldErrors.filedOn ? (
          <p role="alert" className="text-sm text-danger">
            {error.error}
          </p>
        ) : null}
        <Button type="submit" variant="secondary" disabled={pending || !dirty}>
          {pending ? "保存中…" : "保存"}
        </Button>
      </form>
    </section>
  );
}
