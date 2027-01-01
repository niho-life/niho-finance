"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { importFixedAssetsAction, previewFixedAssetImportAction } from "../../actions";

type Preview = { line: number; cells: string[]; error: string; duplicate: boolean };

export function AssetImport({ header, returnHref }: { returnHref: string; header: string[] }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Preview[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const errors = rows.filter((row) => row.error).length;
  function change(next: string) {
    setText(next);
    setRows([]);
    setError("");
  }
  function preview() {
    startTransition(async () => {
      const result = await previewFixedAssetImportAction(text);
      if (!result.ok) return setError(result.error);
      setRows(result.data.rows);
      setIgnored(result.data.ignored);
      setError("");
    });
  }
  function register() {
    startTransition(async () => {
      const result = await importFixedAssetsAction(text);
      if (!result.ok) return setError(result.error);
      toast(`${result.data} 件の資産を登録しました`);
      router.push(returnHref);
    });
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <FormField label="CSV" htmlFor="asset-file">
          <Input
            id="asset-file"
            type="file"
            accept=".csv,text/csv"
            disabled={pending}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              startTransition(async () => {
                try {
                  const bytes = await file.arrayBuffer();
                  try {
                    change(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
                  } catch {
                    change(new TextDecoder("shift_jis").decode(bytes));
                  }
                } catch {
                  setError("CSV を読み込めませんでした");
                }
              });
            }}
          />
        </FormField>
        <a
          className="text-sm font-bold underline"
          download="fixed-assets.csv"
          href={`data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + header.join(",") + "\r\n")}`}
        >
          ひな形の CSV を書き出す
        </a>
      </div>
      <FormField label="表の貼り付け" htmlFor="asset-data" help="見出しを含めて貼り付けます">
        <Textarea
          id="asset-data"
          rows={5}
          value={text}
          disabled={pending}
          onChange={(event) => change(event.currentTarget.value)}
        />
      </FormField>
      <div>
        <Button disabled={!text.trim() || pending} onClick={preview}>
          登録内容を確認
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {rows.length > 0 && (
        <>
          {errors > 0 && (
            <p role="alert" className="text-danger">
              {errors} 行を直すと登録できます
            </p>
          )}
          {ignored.length > 0 && <p className="text-sm">読み取らない列: {ignored.join("、")}</p>}
          <div className="overflow-auto rounded-lg border border-border">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface-2">
                <tr>
                  {["行", "確認", ...header].map((label) => (
                    <th className="whitespace-nowrap p-2" key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.line} className="border-t border-border">
                    <td className="p-2">{row.line}</td>
                    <td className="min-w-44 p-2">
                      {row.error ? (
                        <span className="text-danger">{row.error}</span>
                      ) : row.duplicate ? (
                        "同じ名前・取得日・取得価額の資産があります"
                      ) : (
                        "—"
                      )}
                    </td>
                    {row.cells.map((cell, i) => (
                      <td key={i} className="whitespace-nowrap p-2 tabular-nums">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="text-right">
            <Button variant="primary" disabled={pending || errors > 0} onClick={register}>
              {rows.length} 件の資産を登録
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
