"use client";

import type { previewAttendance } from "@niho-finance/db";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import {
  attendanceTemplateAction,
  previewAttendanceAction,
  saveAttendanceAction,
} from "./attendance-actions";

const hours = (minutes: number) =>
  minutes < 0 ? "要確認" : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

export function AttendanceImport({
  month,
  onImported,
}: {
  month: string;
  onImported: (ids: (string | null)[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewAttendance>> | null>(
    null,
  );
  const [choices, setChoices] = useState<Record<string, string>>({});
  const id = useId();
  const issueCount = preview?.rows.filter(({ errors }) => errors.length > 0).length ?? 0;

  function formOf(upload: File) {
    const form = new FormData();
    form.set("file", upload);
    return form;
  }

  function calculate(upload: File, next: Record<string, string>) {
    start(async () => {
      const result = await previewAttendanceAction(month, formOf(upload), next);
      setError(result.ok ? null : result.error);
      setPreview(result.ok ? result.data : null);
    });
  }

  function download() {
    start(async () => {
      const result = await attendanceTemplateAction(month);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const url = URL.createObjectURL(new Blob([result.data], { type: "text/csv;charset=UTF-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `勤怠集計_${month}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  function save() {
    if (!file) return;
    start(async () => {
      const result = await saveAttendanceAction(month, formOf(file), choices);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      await onImported(result.data.ids);
      setOpen(false);
      setFile(null);
      setChoices({});
      setPreview(null);
    });
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        勤怠の集計
      </Button>
      <Sheet
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        title="勤怠の集計を取り込む"
        footer={
          <Button variant="primary" disabled={!preview || issueCount > 0 || pending} onClick={save}>
            {preview ? `${preview.rows.length} 人分を取り込む` : "取り込む"}
          </Button>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            従業員ごとの出勤・欠勤の日数、時間外・法定休日・深夜の時間を入力します。時間は
            6:30、6時間、6h の形で入れられます。
          </p>
          <Button size="sm" disabled={pending} onClick={download}>
            ひな形を書き出す
          </Button>
          <FormField label="勤怠集計の CSV" htmlFor={id}>
            <Input
              id={id}
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0] ?? null;
                setFile(selected);
                setChoices({});
                setPreview(null);
                if (selected) calculate(selected, {});
              }}
            />
          </FormField>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {issueCount ? (
            <p role="status" className="text-sm text-danger">
              直す行が {issueCount} つあります。行の中で直すと取り込めます。
            </p>
          ) : null}
          {preview ? (
            <ul className="divide-y divide-border rounded-card border border-border">
              {preview.rows.map(({ i, name, employeeId, employeeName, attendance, errors }) => (
                <li key={i} className="space-y-1 p-3 text-sm">
                  <p className="break-words font-bold">
                    {name || `${i + 2} 行目`}
                    {employeeName && employeeName !== name ? ` → ${employeeName}` : ""}
                  </p>
                  <p className="text-muted">
                    出勤 {attendance.attendedDays >= 0 ? attendance.attendedDays : "要確認"} 日 ·
                    時間外 {hours(attendance.overtimeMinutes)}
                    {attendance.over60Minutes > 0 ? " · 60 時間超" : ""}
                  </p>
                  {errors.length > 0 || Object.hasOwn(choices, String(i)) ? (
                    <>
                      {errors.length > 0 ? (
                        <p className="break-words text-danger">{errors.join("。")}</p>
                      ) : null}
                      <FormField label="台帳の従業員" htmlFor={`${id}-${i}`}>
                        <Select
                          id={`${id}-${i}`}
                          value={choices[i] ?? employeeId ?? ""}
                          aria-disabled={pending}
                          onChange={(event) => {
                            if (pending) return;
                            const next = { ...choices, [i]: event.currentTarget.value };
                            setChoices(next);
                            if (file) calculate(file, next);
                          }}
                        >
                          <option value="">選択</option>
                          {preview.employees.map(({ id, name }) => (
                            <option key={id} value={id}>
                              {name} として取り込む
                            </option>
                          ))}
                        </Select>
                      </FormField>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </Sheet>
    </>
  );
}
