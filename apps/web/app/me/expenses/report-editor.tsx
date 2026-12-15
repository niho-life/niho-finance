"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ExpenseReportLine } from "@niho-finance/db";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { saveExpenseReportAction } from "./actions";

type EditorLine = Omit<ExpenseReportLine, "spentOn"> & { spentOn: string; key: number };

interface Kind {
  id: string;
  name: string;
  description: string | null;
  available: boolean;
}

export function ReportEditor({
  today,
  types,
  report,
  claimants,
  claimantId,
}: {
  today: string;
  types: Kind[];
  report?: { id: string; title: string; comment: string | null; lines: ExpenseReportLine[] };
  claimants?: { id: string; name: string }[];
  claimantId?: string;
}) {
  const router = useRouter();
  const prefix = useId();
  const seq = useRef(report?.lines.length ?? 0);
  const [lines, setLines] = useState<EditorLine[]>(() =>
    (report?.lines ?? []).map((line, key) => ({ ...line, key })),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();
  const [receiptMode, setReceiptMode] = useState<number | null>(null);

  function addLine(receipt: boolean) {
    const key = seq.current++;
    const itemId = types.find((item) => item.available)?.id ?? "";
    setLines((rows) => [...rows, { key, itemId, spentOn: today, description: "", amount: "" }]);
    if (receipt) setReceiptMode(key);
  }

  function change(key: number, patch: Partial<EditorLine>) {
    setLines((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function save(form: FormData) {
    form.set("lines", JSON.stringify(lines));
    startTransition(async () => {
      const result = await saveExpenseReportAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      router.push(`/me/expenses/${result.data}`);
      router.refresh();
    });
  }

  return (
    <form action={save} className="flex flex-col gap-5">
      {report ? <input type="hidden" name="id" value={report.id} /> : null}
      {claimants?.length ? (
        <FormField label="立替えた人" htmlFor={`${prefix}-claimant`}>
          <Select id={`${prefix}-claimant`} name="claimantId" defaultValue={claimantId}>
            {claimants.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      <FormField label="題" htmlFor={`${prefix}-title`} required>
        <Input
          id={`${prefix}-title`}
          name="title"
          defaultValue={report?.title}
          maxLength={80}
          required
        />
      </FormField>
      <FormField label="申請者のコメント" htmlFor={`${prefix}-comment`}>
        <Input
          id={`${prefix}-comment`}
          name="comment"
          defaultValue={report?.comment ?? ""}
          maxLength={500}
        />
      </FormField>
      <section className="space-y-4">
        <h2 className="font-semibold">明細</h2>
        {lines.map((line, index) => {
          const field = `${prefix}-${line.key}`;
          const kind = types.find((type) => type.id === line.itemId);
          return (
            <fieldset key={line.key} className="min-w-0 space-y-3 border-b border-border pb-4">
              <legend className="text-sm font-semibold">明細 {index + 1}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="利用日" htmlFor={`${field}-date`} required>
                  <Input
                    id={`${field}-date`}
                    type="date"
                    value={line.spentOn}
                    onChange={(e) => change(line.key, { spentOn: e.target.value })}
                    required
                  />
                </FormField>
                <FormField
                  label="経費の種類"
                  htmlFor={`${field}-kind`}
                  required
                  help={kind?.description ?? undefined}
                >
                  <Select
                    id={`${field}-kind`}
                    value={line.itemId}
                    onChange={(e) => change(line.key, { itemId: e.target.value })}
                    required
                  >
                    <option value="">選ぶ</option>
                    {types
                      .filter((type) => type.available || type.id === line.itemId)
                      .map((type) => (
                        <option key={type.id} value={type.id} disabled={!type.available}>
                          {type.name}
                        </option>
                      ))}
                  </Select>
                </FormField>
                <FormField label="金額（円）" htmlFor={`${field}-amount`} required>
                  <Input
                    id={`${field}-amount`}
                    inputMode="numeric"
                    pattern="[1-9][0-9]*"
                    maxLength={9}
                    value={line.amount}
                    onChange={(e) => change(line.key, { amount: e.target.value })}
                    required
                  />
                </FormField>
                <FormField label="内容" htmlFor={`${field}-description`} required>
                  <Input
                    id={`${field}-description`}
                    maxLength={60}
                    value={line.description}
                    onChange={(e) => change(line.key, { description: e.target.value })}
                    required
                  />
                </FormField>
              </div>
              <details open={receiptMode === line.key || undefined}>
                <summary className="cursor-pointer text-sm">
                  {line.documentId ? "登録済みの証憑を差し替える" : "証憑を追加"}
                </summary>
                <label className="mt-2 block min-w-0 text-sm" htmlFor={`${field}-receipt`}>
                  証憑（写真または PDF）
                </label>
                <input
                  className="max-w-full text-sm"
                  type="file"
                  id={`${field}-receipt`}
                  name={`receipt-${index}`}
                  accept="image/*,application/pdf"
                />
              </details>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLines((rows) => rows.filter((row) => row.key !== line.key))}
              >
                明細を外す
              </Button>
            </fieldset>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => addLine(true)} disabled={lines.length >= 30}>
            証憑から
          </Button>
          <Button size="sm" onClick={() => addLine(false)} disabled={lines.length >= 30}>
            手で追加
          </Button>
        </div>
      </section>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button variant="primary" type="submit" disabled={saving} className="self-start">
        {report ? "保存" : "下書きを保存"}
      </Button>
    </form>
  );
}
