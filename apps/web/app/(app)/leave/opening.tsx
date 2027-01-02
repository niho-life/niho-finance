"use client";
import { useId } from "react";
import { FormField, Input } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { Days, Editor } from "./editor";
import type { Person, LeaveData } from "./data";

function Entry({
  person,
  today,
  previous = false,
}: {
  person: Person;
  today: string;
  previous?: boolean;
}) {
  const id = useId();
  const key = person.id + (previous ? "previous" : "current");
  return (
    <div className="grid gap-3">
      <input type="hidden" name="row" value={key} />
      <input type="hidden" name={key + "employee"} value={person.id} />
      <h4 className="text-sm font-bold">{previous ? "前の付与" : "今の付与"}</h4>
      <FormField htmlFor={id} label="基準日">
        <Input id={id} type="date" name={key + "base"} max={today} className="min-h-11 min-w-0" />
      </FormField>
      <Days name={key + "days"} label="残日数" />
      {!previous && (
        <Days
          name={key + "used"}
          label="基準日からの取得日数"
          info={<InfoButton label="基準日からの取得日数">年 5 日の計算に使います</InfoButton>}
        />
      )}
    </div>
  );
}

export function Opening({
  people,
  today,
  primary,
}: {
  people: Person[];
  today: LeaveData["today"];
  primary?: boolean;
}) {
  return (
    <Editor kind="opening" label="残日数を登録" submit="登録する" primary={primary}>
      {people.map((person) => (
        <section className="grid min-w-0 gap-3 border-b border-border pb-4" key={person.id}>
          <h3 className="break-all font-bold">{person.name}</h3>
          {person.grants.length === 0 && <Entry person={person} today={today} />}
          <details>
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold">
              前の付与を足す
            </summary>
            <Entry person={person} today={today} previous />
          </details>
        </section>
      ))}
    </Editor>
  );
}
