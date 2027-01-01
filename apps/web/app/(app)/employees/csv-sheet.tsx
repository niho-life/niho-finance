"use client";

import type { previewEmployeeCsv } from "@niho-finance/db";
import { useState, useTransition } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { importAction, previewAction } from "./actions";

export function CsvButton({ owner }: { owner: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setOpen(true)}>
        CSV を取り込む
      </Button>
      {open && <CsvSheet owner={owner} close={() => setOpen(false)} />}
    </>
  );
}

type Preview = Awaited<ReturnType<typeof previewEmployeeCsv>>;

function CsvSheet({ owner, close }: { owner: boolean; close: () => void }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [source, setSource] = useState<{ form: FormData; preview: Preview } | null>(null);
  const [lines, setLines] = useState<number[]>([]);
  const sample =
    "名前,区分,入社日" +
    (owner ? ",メール" : "") +
    "\r\n架空 花子,従業員,2027-01-01" +
    (owner ? ",hanako@example.com" : "") +
    "\r\n";
  const rows = source?.preview.rows ?? [];
  const blocked = rows.some((row) => row.errors.length > 0);
  return (
    <Sheet
      open
      wide
      title="従業員の一括登録"
      onClose={() => {
        if (!pending) close();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={close}>
            キャンセル
          </Button>
          <Button
            variant="primary"
            disabled={pending || !source || blocked || !lines.length}
            onClick={() => {
              if (!source) return;
              start(async () => {
                const result = await importAction(source.form, source.preview.version, lines);
                if (!result.ok) return setError(result.error);
                toast(result.data + " 人を登録しました");
                close();
              });
            }}
          >
            {pending ? "処理中…" : lines.length + " 人を登録する"}
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap gap-2">
        <a
          className={buttonClass({ variant: "secondary" })}
          download="employees.csv"
          href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFF" + sample)}
        >
          見本を取得する
        </a>
        <label
          className={buttonClass({ variant: "secondary" }) + " cursor-pointer focus-within:outline"}
        >
          CSV を選ぶ
          <input
            className="sr-only"
            type="file"
            disabled={pending}
            accept=".csv,text/csv"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              event.currentTarget.value = "";
              const form = new FormData();
              form.set("csv", file);
              setError("");
              setSource(null);
              setLines([]);
              start(async () => {
                const result = await previewAction(form);
                if (!result.ok) return setError(result.error);
                setSource({ form, preview: result.data });
                setLines(
                  result.data.rows
                    .filter((row) => !row.duplicate && !row.repeated && !row.errors.length)
                    .map((row) => row.line),
                );
              });
            }}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-danger">
          {error}
        </p>
      )}
      <ul className="mt-3 divide-y divide-border">
        {rows.map((row) => (
          <li key={row.line} className="py-3 text-sm">
            <label className="flex min-h-11 items-start gap-3">
              <input
                type="checkbox"
                className="mt-1"
                disabled={pending || row.errors.length > 0}
                checked={lines.includes(row.line)}
                onChange={(event) =>
                  setLines(
                    event.currentTarget.checked
                      ? [...lines, row.line]
                      : lines.filter((line) => line !== row.line),
                  )
                }
              />
              <span className="min-w-0 break-all">
                <span className="font-bold">
                  {row.line} 行目 {row.name}
                </span>
                <span className="block text-muted">
                  {row.kind === "officer" ? "役員" : row.kind === "employee" ? "従業員" : "—"}{" "}
                  {row.hiredOn} {row.email}
                </span>
                {row.duplicate && <span className="block">登録済みの名前</span>}
                {row.repeated && <span className="block">CSV 内の同名</span>}
                {row.errors.map((message) => (
                  <span key={message} className="block text-danger">
                    {message}
                  </span>
                ))}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
