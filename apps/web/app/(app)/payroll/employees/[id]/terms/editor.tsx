"use client";

import type { LaborNoticeTerms } from "@niho-finance/db";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { issueNoticeAction } from "./actions";

type Fields = { name: keyof LaborNoticeTerms; label: string; required?: boolean };
export function NoticeEditor({
  id,
  version,
  prior,
  fields,
}: {
  id: string;
  version: number;
  prior: Partial<LaborNoticeTerms>;
  fields: Fields[];
}) {
  const key = useId();
  const [open, setOpen] = useState(false);
  const [fixed, setFixed] = useState(prior.kind === "fixed");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const label = version ? "新しい版を作る" : "労働条件通知書を作る";
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            startTransition(async () => {
              const result = await issueNoticeAction(id, form);
              if (result.ok) {
                setError("");
                setOpen(false);
              } else setError(result.error);
            });
          }}
        >
          <input type="hidden" name="currentVersion" value={version} />
          <FormField label="契約期間" htmlFor={key + "-kind"} required>
            <Select
              id={key + "-kind"}
              name="kind"
              value={fixed ? "fixed" : "indefinite"}
              onChange={(event) => setFixed(event.currentTarget.value === "fixed")}
            >
              <option value="indefinite">期間の定めなし</option>
              <option value="fixed">有期</option>
            </Select>
          </FormField>
          {(
            [
              ["startsOn", "契約の開始日", true],
              ...(fixed
                ? ([
                    ["endsOn", "契約の終了日", true],
                    ["serviceFrom", "通算する契約の初日", false],
                  ] as const)
                : []),
            ] as const
          ).map(([name, title, required]) => (
            <FormField key={name} label={title} htmlFor={key + name} required={required}>
              <Input
                id={key + name}
                type="date"
                name={name}
                required={required}
                defaultValue={prior[name] ?? ""}
              />
            </FormField>
          ))}
          {[
            ...(fixed
              ? [
                  { name: "renewal" as const, label: "更新の有無と判断基準", required: true },
                  { name: "renewalLimit" as const, label: "更新の上限", required: true },
                  { name: "limitReason" as const, label: "更新上限を新設・短縮する理由" },
                  { name: "conversion" as const, label: "無期転換後の労働条件" },
                ]
              : []),
            ...fields,
            { name: "additional" as const, label: "その他の労働条件" },
          ].map(({ name, label: title, required }) => (
            <FormField key={name} label={title} htmlFor={key + name} required={required ?? false}>
              <Textarea
                id={key + name}
                name={name}
                required={required ?? false}
                rows={2}
                defaultValue={String(prior[name] ?? "")}
              />
            </FormField>
          ))}
          <Checkbox
            name="signature"
            label="署名欄を付ける"
            defaultChecked={prior.signature ?? false}
          />
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending}>
            {pending ? "発行中…" : "発行する"}
          </Button>
        </form>
      </Sheet>
    </>
  );
}
