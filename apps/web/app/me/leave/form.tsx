"use client";
import { useId, useState, useEffect } from "react";
import type { CalendarDate } from "@niho-finance/ledger";
import { previewCompanyLeave, registerCompanyLeave, saveLeave } from "@/app/(app)/leave/actions";
import type { Person } from "@/app/(app)/leave/data";
import { Editor } from "@/app/(app)/leave/editor";
import { advance, balanceMetrics } from "@/app/(app)/leave/summary";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { formatDate } from "@/lib/format";
import { previewLeave, submitLeave } from "./actions";

export function LeaveForm({
  limit,
  hourly,
  attendance,
  types = [],
  holidays = [],
  company,
}: {
  limit: string;
  hourly?: boolean;
  attendance?: boolean;
  types?: { id: string; name: string; paid: boolean }[];
  holidays?: string[];
  /** 会社が登録するとき。1 日・半日の有給休暇は前借りを確かめて登録できる。 */
  company?: { person: Person; today: CalendarDate };
}) {
  const id = useId();
  const initial = company?.today ?? "";
  const employeeId = company?.person.id;
  const [startsOn, setStart] = useState<string>(initial);
  const [endsOn, setEnd] = useState<string>(initial);
  const [choice, setChoice] = useState("paid");
  const [workOn, setWork] = useState("");
  const [hours, setHours] = useState("1");
  const special = types.find((t) => t.id === choice);
  const kind = special ? "special" : choice;
  const linked = kind === "swap" || kind === "compensatory";
  const [unit, setUnit] = useState("day");
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ key: string; error: string | null; count: string } | null>(
    null,
  );
  const use = !!company && kind === "paid" && unit !== "hour";
  const single = linked || use || unit === "hour";
  const { blocked, shortage } = use
    ? advance(company.person, company.today, startsOn, unit === "half")
    : {};
  const key = [startsOn, endsOn, unit, choice, workOn, hours].join("/");
  const current = result?.key === key ? result : null;
  useEffect(() => {
    if (
      !open ||
      use ||
      !startsOn ||
      (!single && !endsOn) ||
      (linked && !workOn) ||
      (unit === "hour" && !hours)
    )
      return;
    let active = true;
    async function preview() {
      try {
        const input = {
          startsOn,
          endsOn: single ? undefined : endsOn,
          unit,
          kind,
          workOn: linked ? workOn : undefined,
          minutes: unit === "hour" ? Number(hours) * 60 : undefined,
          specialLeaveTypeId: special?.id,
        };
        const response = await (employeeId
          ? previewCompanyLeave(employeeId, input)
          : previewLeave(input));
        if (!active) return;
        if (!response.ok) setResult({ key, error: response.error, count: "" });
        else {
          const { calendarDays, dates, error, warning } = response.data;
          setResult({
            key,
            error,
            count: linked
              ? (warning ?? "")
              : unit === "hour"
                ? ""
                : calendarDays + " 日間（労働日 " + dates.length + " 日）",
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
  }, [
    open,
    startsOn,
    endsOn,
    unit,
    key,
    kind,
    workOn,
    hours,
    special?.id,
    single,
    linked,
    use,
    employeeId,
  ]);
  return (
    <Editor
      primary
      label={company ? "休暇を登録" : "休暇を申請する"}
      submit={company ? (shortage ? "前借りで登録する" : "登録する") : "申請する"}
      onOpenChange={(value) => {
        setOpen(value);
        setStart(initial);
        setEnd(initial);
        setWork("");
        setResult(null);
      }}
      onSave={(form) => {
        if (!employeeId) return submitLeave(form);
        if (!use) return registerCompanyLeave(employeeId, form);
        form.set("employee", employeeId);
        form.set("date", startsOn);
        form.set("leave", unit);
        if (shortage) form.set("advance", "1");
        return saveLeave("use", form);
      }}
      disabled={use ? !startsOn || !!blocked : !current || !!current.error}
    >
      {company && kind === "paid" && (
        <p className="text-sm">
          {balanceMetrics(company.person)
            .map((metric) => metric.join(" "))
            .join("・")}
        </p>
      )}
      <FormField label="種類" htmlFor={id}>
        <Select
          id={id}
          className="min-h-11 min-w-0"
          value={choice}
          onChange={(e) => {
            setChoice(e.target.value);
            setUnit("day");
            setWork("");
            setStart(initial);
            setEnd(initial);
          }}
        >
          <option value="paid">有給休暇</option>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name + (t.paid ? "" : "（無給）")}
            </option>
          ))}
          {attendance && <option value="swap">振替</option>}
          {attendance && holidays.length > 0 && <option value="compensatory">代休</option>}
        </Select>
      </FormField>
      <input type="hidden" name="kind" value={kind} />
      {special && <input type="hidden" name="specialLeaveTypeId" value={special.id} />}
      {linked && (
        <FormField label={kind === "swap" ? "働く日" : "休日出勤日"} htmlFor={id + "work"} required>
          {kind === "swap" ? (
            <Input
              className="min-h-11 min-w-0"
              type="date"
              name="workOn"
              id={id + "work"}
              value={workOn}
              onChange={(e) => setWork(e.target.value)}
              required
            />
          ) : (
            <Select
              className="min-h-11 min-w-0"
              name="workOn"
              id={id + "work"}
              value={workOn}
              onChange={(e) => setWork(e.target.value)}
              required
            >
              <option value="">選択</option>
              {holidays.map((d) => (
                <option value={d} key={d}>
                  {formatDate(d)}
                </option>
              ))}
            </Select>
          )}
        </FormField>
      )}
      <FormField
        label={linked ? "休む日" : single ? "取得日" : "開始日"}
        htmlFor={id + "start"}
        required
      >
        <Input
          className="min-h-11 min-w-0"
          id={id + "start"}
          type="date"
          name="startsOn"
          max={kind === "paid" ? limit : undefined}
          required
          value={startsOn}
          onChange={(e) => {
            const day = e.target.value;
            setStart(day);
            if (endsOn === startsOn || day > endsOn) setEnd(day);
          }}
        />
      </FormField>
      {!single && (
        <FormField label="終了日" htmlFor={id + "end"} required>
          <Input
            className="min-h-11 min-w-0"
            id={id + "end"}
            type="date"
            name="endsOn"
            min={startsOn}
            max={kind === "paid" ? limit : undefined}
            required
            value={endsOn}
            onChange={(e) => setEnd(e.target.value)}
          />
        </FormField>
      )}
      {kind === "paid" && (
        <FormField label="単位" htmlFor={id + "unit"}>
          <Select
            name="unit"
            id={id + "unit"}
            className="min-h-11 min-w-0"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
          >
            <option value="day">1 日</option>
            <option value="half">半日</option>
            {hourly && <option value="hour">時間単位</option>}
          </Select>
        </FormField>
      )}
      {unit === "hour" && (
        <FormField label="時間数" htmlFor={id + "hours"} required>
          <Input
            className="min-h-11 min-w-0"
            type="number"
            min={1}
            step={1}
            id={id + "hours"}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            required
          />
          <input type="hidden" name="minutes" value={Number(hours) * 60} />
        </FormField>
      )}
      <div aria-live="polite" className="min-h-5 text-sm">
        {linked && current?.count ? <p className="text-danger">{current.count}</p> : current?.count}
        {(blocked || shortage || current?.error) && (
          <p className="text-danger">{blocked ?? shortage ?? current?.error}</p>
        )}
      </div>
      {kind !== "swap" && !use && (
        <FormField label="理由（任意）" htmlFor={id + "reason"}>
          <Textarea name="reason" id={id + "reason"} maxLength={500} />
        </FormField>
      )}
    </Editor>
  );
}
