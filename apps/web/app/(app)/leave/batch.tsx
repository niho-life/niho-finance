"use client";
import { useId, useState } from "react";
import { statutoryLeave } from "@niho-finance/payroll";
import { Checkbox, FormField, Select } from "@/components/ui/form";
import { formatDate } from "@/lib/format";
import { Days, Editor } from "./editor";
import type { Person } from "./data";

function Proposal({
  person,
  included,
  toggle,
}: {
  person: Person;
  included: boolean;
  toggle: () => void;
}) {
  const id = useId();
  const p = person.proposal!;
  const [annual, setAnnual] = useState("");
  const statutory = (value: string) =>
    statutoryLeave(p.round, p.weekdays, p.weeklyMinutes, value ? Number(value) : undefined);
  const required = (value: string) => Math.max(0, statutory(value) - p.granted);
  const days = statutory(annual);
  const rate = person.attendance?.complete ? person.attendance.rate : null;
  const low = rate !== null && rate < 80;
  const [amount, setAmount] = useState(String(low ? 0 : required(annual)));
  return (
    <section className="grid min-w-0 gap-2 border-b border-border pb-4">
      <Checkbox
        label={person.name}
        className="min-h-11 break-all font-bold"
        name={person.id + "include"}
        checked={included}
        onChange={toggle}
      />
      <input type="hidden" name="row" value={person.id} />
      <input type="hidden" name={person.id + "employee"} value={person.id} />
      <input type="hidden" name={person.id + "base"} value={p.baseOn} />
      <input type="hidden" name={person.id + "statutory"} value={days} />
      <p className="text-sm text-muted">
        基準日 {formatDate(p.baseOn)}・{p.round} 回目・週 {p.weekdays} 日{" "}
        {Math.floor(p.weeklyMinutes / 60)} 時間
        {p.weeklyMinutes % 60 ? " " + (p.weeklyMinutes % 60) + " 分" : ""}
      </p>
      <p className={low ? "text-sm text-danger" : "text-sm"}>
        出勤率 {rate === null ? "記録なし" : rate + "%"}
        {low && "（8 割未満）"}
      </p>
      {p.weekdays <= 4 && p.weeklyMinutes < 1800 && (
        <FormField label="年の所定労働日数" htmlFor={id}>
          <Select
            id={id}
            className="min-h-11"
            name={person.id + "annual"}
            disabled={!included}
            value={annual}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setAnnual(value);
              setAmount(String(low ? 0 : required(value)));
            }}
          >
            <option value="">週 {p.weekdays} 日から計算</option>
            {[
              [169, 216],
              [121, 168],
              [73, 120],
              [48, 72],
            ].map(([min, max]) => (
              <option key={min} value={min}>
                {min}〜{max} 日
              </option>
            ))}
          </Select>
        </FormField>
      )}
      <Days
        key={annual}
        name={person.id + "days"}
        label="付与日数"
        value={Number(amount)}
        required={included}
        disabled={!included}
        onChange={setAmount}
      />
      {amount && Number(amount) === 0 && <p className="text-sm text-muted">付与なし</p>}
    </section>
  );
}

export function Batch({
  people,
  primary,
  initialOpen,
}: {
  people: Person[];
  primary: boolean;
  initialOpen: boolean;
}) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const count = people.filter((p) => !excluded.includes(p.id)).length;
  return (
    <Editor
      kind="batch"
      label={people.length + " 人に付与する"}
      primary={primary}
      initialOpen={initialOpen}
      disabled={!count}
      submit={count + " 人に付与する"}
    >
      {people.map((person) => (
        <Proposal
          key={person.id}
          person={person}
          included={!excluded.includes(person.id)}
          toggle={() =>
            setExcluded(
              excluded.includes(person.id)
                ? excluded.filter((id) => id !== person.id)
                : [...excluded, person.id],
            )
          }
        />
      ))}
    </Editor>
  );
}
