"use client";

import type { previewAttendance } from "@niho-finance/db";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import {
  attendanceTemplateAction,
  previewAttendanceAction,
  saveAttendanceAction,
} from "./attendance-actions";

import {
  leaveAmount,
  attendanceDays,
  attendanceMinutes,
  openItems,
  type AttendanceMapping,
} from "@niho-finance/payroll";
import { AttendanceColumns } from "./attendance-columns";
import { AttendanceReview } from "./attendance-review";

export type Preview = Awaited<ReturnType<typeof previewAttendance>>;
export function AttendanceImport({
  month,
  onImported,
  csvOnly = false,
}: {
  csvOnly?: boolean;
  month: string;
  onImported: (
    ids: (string | null)[],
    rows: Preview["rows"],
    amounts: { id: string; base: string | undefined; commute: string | undefined }[],
  ) => Promise<void>;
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
  const [mapping, setMapping] = useState<AttendanceMapping | null>(null);
  const [days, setDays] = useState("");
  const [average, setAverage] = useState("");
  const scheduledDays = days.trim() ? attendanceDays(days) : null;
  const averageWorkMinutes = /^\d+:[0-5]\d$/.test(average.trim())
    ? attendanceMinutes(average)
    : null;
  const [usePaidLeave, setUsePaidLeave] = useState(false);
  const options = {
    usePaidLeave,
    choices,
    mapping: preview?.mapping,
    scheduledDays: scheduledDays ?? undefined,
    averageWorkMinutes: averageWorkMinutes || undefined,
  };
  const ready =
    preview &&
    (!preview.needs.scheduledDays || scheduledDays !== null) &&
    (!preview.needs.averageWorkMinutes || !!averageWorkMinutes);
  const [checked, setChecked] = useState(false);
  const unsettled =
    preview && mapping
      ? openItems(
          mapping,
          preview.columns.map(({ name }) => name),
          preview.decisions,
          new Set(preview.columns.filter(({ numeric }) => numeric).map(({ name }) => name)),
        )
      : null;
  const undecided = unsettled
    ? unsettled.required.length +
      unsettled.missing.length +
      unsettled.ambiguous.length +
      (unsettled.timeFormat ? 1 : 0)
    : 0;

  function reset() {
    setUsePaidLeave(false);
    setFile(null);
    setChoices({});
    setPreview(null);
    setMapping(null);
    setDays("");
    setAverage("");
    setError(null);
    setChecked(false);
  }
  function close() {
    reset();
    setOpen(false);
  }

  function formOf(upload: File) {
    const form = new FormData();
    form.set("file", upload);
    return form;
  }

  function calculate(upload: File, next: Partial<typeof options>) {
    if (pending) return;
    start(async () => {
      const result = await previewAttendanceAction(month, formOf(upload), next);
      setError(result.ok ? null : result.error);
      if (!result.ok) {
        setChecked(false);
        return;
      }
      setPreview(result.data);
      setMapping(result.data.step === "mapping" ? result.data.mapping : null);
      setChecked(
        (!result.data.needs.scheduledDays || next.scheduledDays !== undefined) &&
          (!result.data.needs.averageWorkMinutes || !!next.averageWorkMinutes),
      );
    });
  }

  function download() {
    if (pending) return;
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
    if (pending || !file || !preview) return;
    start(async () => {
      const result = await saveAttendanceAction(month, formOf(file), {
        ...options,
        confirmed: preview?.version,
      });
      if (!result.ok) {
        setError(result.error);
        setChecked(false);
        return;
      }
      await onImported(result.data.ids, preview.rows, result.data.amounts);
      close();
    });
  }

  return (
    <>
      <Button className="min-h-11" onClick={() => setOpen(true)}>
        {csvOnly ? "CSVを取り込む" : "勤怠を取り込む"}
      </Button>
      <Sheet
        wide
        open={open}
        onClose={() => {
          if (!pending) close();
        }}
        title="勤怠の集計を取り込む"
        footer={
          mapping && file ? (
            <>
              {undecided > 0 ? (
                <span role="status" className="self-center text-sm">
                  決めていない項目 {undecided} 件
                </span>
              ) : null}
              <Button
                variant="primary"
                aria-disabled={pending}
                disabled={undecided > 0}
                onClick={() => calculate(file, { ...options, mapping })}
              >
                この対応で確認する
              </Button>
            </>
          ) : preview && file ? (
            <>
              <Button
                aria-disabled={pending}
                onClick={() => {
                  if (pending) return;
                  setChoices({});
                  setMapping(preview.mapping);
                  setError(null);
                }}
              >
                列の対応を直す
              </Button>
              {!checked && ready ? (
                <Button aria-disabled={pending} onClick={() => calculate(file, options)}>
                  内容を確認し直す
                </Button>
              ) : null}
              <Button
                variant="primary"
                disabled={!ready || !checked || preview.rows.some((row) => row.errors.length > 0)}
                aria-disabled={pending}
                onClick={save}
              >
                {preview.rows.length} 人分を取り込む
              </Button>
            </>
          ) : null
        }
      >
        <fieldset className="min-w-0 space-y-4">
          <Button className="min-h-11" aria-disabled={pending} onClick={download}>
            ひな形を書き出す
          </Button>
          <FormField label="勤怠集計の CSV" htmlFor={id}>
            <Input
              id={id}
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0] ?? null;
                reset();
                setFile(selected);
                if (selected) calculate(selected, { choices: {} });
              }}
            />
          </FormField>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          {preview &&
            (mapping ? (
              <AttendanceColumns preview={preview} mapping={mapping} onChange={setMapping} />
            ) : (
              <>
                {preview.rows.some((r) => r.registeredLeave > 0 || r.registeredMinutes > 0) && (
                  <section className="grid gap-2">
                    <h3 className="font-bold">有給休暇</h3>
                    <ul className="divide-y divide-border rounded-card border border-border">
                      {preview.rows
                        .filter((r) => r.registeredLeave > 0 || r.registeredMinutes > 0)
                        .map((r) => (
                          <li
                            key={r.i}
                            className="flex flex-wrap justify-between gap-x-3 p-3 text-sm"
                          >
                            <span className="break-all font-bold">{r.employeeName}</span>
                            <span className="num">
                              {leaveAmount(r.registeredLeave, r.registeredMinutes)}
                            </span>
                          </li>
                        ))}
                    </ul>
                    <Checkbox
                      className="min-h-11"
                      label="登録済みの有休を使う"
                      checked={usePaidLeave}
                      onChange={(e) => {
                        const next = e.currentTarget.checked;
                        setUsePaidLeave(next);
                        if (file) calculate(file, { ...options, usePaidLeave: next });
                      }}
                    />
                  </section>
                )}
                <AttendanceReview
                  preview={preview}
                  days={days}
                  average={average}
                  choices={choices}
                  onDays={(value) => {
                    setDays(value);
                    setChecked(false);
                  }}
                  onAverage={(value) => {
                    setAverage(value);
                    setChecked(false);
                  }}
                  choose={(i, value) => {
                    const next = { ...choices, [i]: value };
                    setChoices(next);
                    if (file) calculate(file, { ...options, choices: next });
                  }}
                />
              </>
            ))}
        </fieldset>
      </Sheet>
    </>
  );
}
