"use client";
import { useId, useState, useEffect } from "react";
import { Editor } from "@/app/(app)/leave/editor";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { previewLeave, submitLeave } from "./actions";

export function LeaveForm({ limit }: { limit: string }) {
  const id = useId();
  const [startsOn, setStart] = useState("");
  const [endsOn, setEnd] = useState("");
  const [unit, setUnit] = useState("day");
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ key: string; error: string | null; count: string } | null>(
    null,
  );
  const key = [startsOn, endsOn, unit].join("/");
  const current = result?.key === key ? result : null;
  useEffect(() => {
    if (!open || !startsOn || !endsOn) return;
    let active = true;
    async function preview() {
      try {
        const response = await previewLeave({ startsOn, endsOn, unit });
        if (!active) return;
        if (!response.ok) setResult({ key, error: response.error, count: "" });
        else {
          const { calendarDays, dates, error } = response.data;
          setResult({
            key,
            error,
            count: calendarDays + " 日間（労働日 " + dates.length + " 日）",
          });
        }
      } catch {
        if (active)
          setResult({ key, error: "期間を確認できません。もう一度選んでください", count: "" });
      }
    }
    const timer = setTimeout(() => {
      void preview();
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, startsOn, endsOn, unit, key]);
  return (
    <Editor
      primary
      label="休暇を申請する"
      submit="申請する"
      onOpenChange={(value) => {
        setOpen(value);
        setResult(null);
      }}
      onSave={submitLeave}
      disabled={!current || !!current.error}
    >
      <FormField label="種類" htmlFor={id}>
        <Select name="kind" id={id} className="min-h-11">
          <option value="paid">有給休暇</option>
        </Select>
      </FormField>
      <FormField label="開始日" htmlFor={id + "start"} required>
        <Input
          className="min-h-11 min-w-0"
          id={id + "start"}
          type="date"
          name="startsOn"
          max={limit}
          required
          value={startsOn}
          onChange={(e) => {
            const day = e.target.value;
            setStart(day);
            if (endsOn === startsOn || day > endsOn) setEnd(day);
          }}
        />
      </FormField>
      <FormField label="終了日" htmlFor={id + "end"} required>
        <Input
          className="min-h-11 min-w-0"
          id={id + "end"}
          type="date"
          name="endsOn"
          min={startsOn}
          max={limit}
          required
          value={endsOn}
          onChange={(e) => setEnd(e.target.value)}
        />
      </FormField>
      <FormField label="単位" htmlFor={id + "unit"}>
        <Select
          name="unit"
          id={id + "unit"}
          className="min-h-11"
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
        >
          <option value="day">1 日</option>
          <option value="half">半日</option>
        </Select>
      </FormField>
      <div aria-live="polite" className="min-h-5 text-sm">
        {current?.count}
        {current?.error && <p className="text-danger">{current.error}</p>}
      </div>
      <FormField label="理由（任意）" htmlFor={id + "reason"}>
        <Textarea name="reason" id={id + "reason"} maxLength={500} />
      </FormField>
    </Editor>
  );
}
