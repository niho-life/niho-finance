"use client";

import { priorFields, type PriorField, type PriorMapping } from "@niho-finance/payroll";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { ColumnFields } from "../../runs/new/attendance-columns";
import { previewPriorAction, priorTemplateAction, savePriorAction } from "./actions";
import { PANEL, PRIOR_LABELS } from "./labels";
import { Review, type Preview } from "./review";

/** Columns that several headings add up to (姓・名, 健康保険料・厚生年金保険料). */
const MULTIPLE = new Set<PriorField>(["employee", "socialInsurance"]);

/** CSV か表計算からの貼り付け → 列の対応 → 確認 → 登録. */
export function PriorPayImport() {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [source, setSource] = useState<File | string | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<PriorMapping>();

  const formOf = (value: File | string) => {
    const form = new FormData();
    form.set(typeof value === "string" ? "paste" : "file", value);
    return form;
  };
  /** Reads the file again with these columns; the button to register follows what it shows. */
  const read = (value: File | string, columns?: PriorMapping) => {
    setSource(value);
    setMapping(columns);
    setError("");
    start(async () => {
      const result = await previewPriorAction(formOf(value), columns);
      if (!result.ok) {
        setPreview(null);
        setError(result.error);
        return;
      }
      setMapping(result.data.mapping ?? undefined);
      setPreview(result.data);
    });
  };
  const clear = () => {
    setSource(null);
    setPreview(null);
    setMapping(undefined);
    setError("");
  };
  const mapColumns = (change: (fields: PriorMapping["fields"]) => void) => {
    if (!mapping || !source || pending) return;
    const fields = { ...mapping.fields };
    change(fields);
    const sameTotal = fields.socialInsurance.join() === mapping.fields.socialInsurance.join();
    read(source, {
      ...mapping,
      fields,
      ...(sameTotal ? {} : { socialTotalIncludesEmployment: undefined }),
    });
  };
  const save = () =>
    start(async () => {
      if (!source || !preview) return;
      const result = await savePriorAction(formOf(source), mapping, preview.version);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      clear();
      setFileKey((key) => key + 1);
      toast(`${result.data.count} 行を登録しました`);
      router.refresh();
    });
  const template = () =>
    start(async () => {
      const result = await priorTemplateAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const url = URL.createObjectURL(new Blob([result.data], { type: "text/csv;charset=UTF-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "導入前の給与.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  /** Without these columns no line can be read: the columns come first then. */
  const unmapped =
    !!mapping &&
    (!mapping.fields.employee.length ||
      !mapping.fields.taxablePay.length ||
      !(mapping.fields.paymentDate.length || mapping.fields.payMonth.length));
  const pasted = typeof source === "string" ? source : "";

  return (
    <div className="min-w-0 space-y-5">
      <fieldset disabled={pending} className={PANEL}>
        <div className="flex flex-wrap items-end gap-3">
          <FormField htmlFor="prior-file" label="CSV" className="flex-1 basis-60">
            <Input
              key={fileKey}
              className="max-w-full"
              type="file"
              id="prior-file"
              accept=".csv,text/csv"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) read(file);
                else clear();
              }}
            />
          </FormField>
          <Button variant="ghost" onClick={template}>
            ひな形を書き出す
          </Button>
        </div>
        <FormField label="表計算からの貼り付け" htmlFor="prior-paste">
          <Textarea
            id="prior-paste"
            rows={2}
            value={pasted}
            onChange={(event) => {
              const text = event.target.value;
              setFileKey((key) => key + 1);
              if (text.trim()) read(text);
              else clear();
            }}
          />
        </FormField>
      </fieldset>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {preview && mapping ? (
        <>
          <details className={PANEL} open={unmapped}>
            <summary className="cursor-pointer font-bold">列の対応</summary>
            <ColumnFields
              id="prior"
              fields={priorFields}
              labels={PRIOR_LABELS}
              selected={mapping.fields}
              requiredFields={["employee", "taxablePay"]}
              columns={preview.columns}
              add={(key, name) =>
                mapColumns((fields) => {
                  for (const field of priorFields)
                    fields[field] = fields[field].filter((column) => column !== name);
                  fields[key] = MULTIPLE.has(key) ? [...fields[key], name] : [name];
                })
              }
              remove={(key, name) =>
                mapColumns((fields) => {
                  fields[key] = fields[key].filter((column) => column !== name);
                })
              }
            />
          </details>
          {preview.socialTotal && source ? (
            <FormField
              htmlFor="prior-social-total"
              label={`「${preview.socialTotal}」の雇用保険料`}
              required
            >
              <Select
                id="prior-social-total"
                className="max-w-60"
                disabled={pending}
                value={String(mapping.socialTotalIncludesEmployment ?? "")}
                onChange={(event) => {
                  const { value } = event.target;
                  read(source, {
                    ...mapping,
                    socialTotalIncludesEmployment: value ? value === "true" : undefined,
                  });
                }}
              >
                <option value="">選択してください</option>
                <option value="true">含む</option>
                <option value="false">含まない</option>
              </Select>
            </FormField>
          ) : null}
          <Review preview={preview} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" disabled={pending || !preview.ready} onClick={save}>
              {`${preview.totals.length} 人・${preview.months} か月分を登録する`}
            </Button>
            <span className="text-sm text-muted">仕訳は作成しません</span>
          </div>
        </>
      ) : null}
    </div>
  );
}
