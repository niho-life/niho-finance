"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";

const FIELDS = {
  name: [["name", "氏名"]],
  address: [
    ["postalCode", "郵便番号"],
    ["municipality", "市区町村"],
    ["street", "番地・建物"],
  ],
  bank: [
    ["bankName", "金融機関"],
    ["bankBranch", "支店"],
    ["bankNumber", "口座番号"],
    ["bankHolder", "口座名義"],
  ],
} as const;

export function ProfileChangeFields({
  save,
  employee = false,
}: {
  save: (form: FormData) => Promise<ActionResult<void>>;
  employee?: boolean;
}) {
  const prefix = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<keyof typeof FIELDS>("bank");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        {employee ? "変更を届ける" : "登録情報を変更する"}
      </Button>
      <Sheet
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        title="登録情報の変更"
      >
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            start(async () => {
              const result = await save(data);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              setOpen(false);
              toast(employee ? "変更を届けました" : "登録情報を更新しました");
            });
          }}
        >
          <FormField label="変更する項目" htmlFor={prefix}>
            <Select
              id={prefix}
              name="kind"
              value={kind}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "bank" || value === "name" || value === "address") setKind(value);
              }}
            >
              <option value="bank">振込先</option>
              <option value="address">住所</option>
              <option value="name">氏名</option>
            </Select>
          </FormField>
          {FIELDS[kind].map(([name, label]) => (
            <FormField key={name} label={label} htmlFor={`${prefix}-${name}`}>
              <Input
                id={`${prefix}-${name}`}
                name={name}
                maxLength={name === "street" ? 160 : 100}
                inputMode={name === "bankNumber" || name === "postalCode" ? "numeric" : undefined}
                required={name !== "postalCode"}
              />
            </FormField>
          ))}
          {kind === "bank" ? (
            <FormField label="口座の種類" htmlFor={`${prefix}-type`}>
              <Select name="bankType" id={`${prefix}-type`} defaultValue="ordinary">
                <option value="ordinary">普通</option>
                <option value="current">当座</option>
              </Select>
            </FormField>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending} variant="primary">
            {pending ? "保存中…" : employee ? "経理に届ける" : "変更を保存する"}
          </Button>
        </form>
      </Sheet>
    </>
  );
}
