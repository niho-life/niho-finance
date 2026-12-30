"use client";
import { useId, useState, type ComponentProps } from "react";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { leaveExpiry } from "@niho-finance/payroll";
import { LeaveForm } from "@/app/me/leave/form";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { formatDate } from "@/lib/format";
import type { Person } from "./data";
import { Days, Editor } from "./editor";
import { Opening } from "./opening";

type Props = { person: Person; today: CalendarDate };

function Grant({ person, today }: Props) {
  const id = useId();
  const [base, setBase] = useState<string>(today);
  const expiry = isCalendarDate(base) ? leaveExpiry(base) : undefined;
  return (
    <Editor kind="grant" label="付与を登録" submit="登録する">
      <input type="hidden" name="row" value="grant" />
      <input type="hidden" name="grantemployee" value={person.id} />
      <FormField label="基準日" htmlFor={id} required>
        <Input
          className="min-h-11 min-w-0"
          id={id}
          name="grantbase"
          type="date"
          max={today}
          required
          value={base}
          onChange={(e) => setBase(e.currentTarget.value)}
        />
      </FormField>
      <Days label="付与日数" name="grantdays" required />
      <Days
        label="うち法定の日数"
        name="grantstatutory"
        info={<InfoButton label="うち法定の日数">年 5 日の対象かどうかの判定に使います</InfoButton>}
      />
      <div className="flex items-center gap-1">
        <Checkbox label="法定の付与を分けて前倒し" name="grantadvance" className="min-h-11" />
        <InfoButton label="法定の付与を分けて前倒し">
          法定の日数の合計が 10 日に達した日から年 5 日を数えます
        </InfoButton>
      </div>
      <FormField label="期限" htmlFor={id + "expiry"} required>
        <Input
          className="min-h-11 min-w-0"
          id={id + "expiry"}
          type="date"
          name="grantexpires"
          min={expiry}
          key={base}
          defaultValue={expiry}
          required
        />
      </FormField>
      <FormField label="メモ" htmlFor={id + "memo"}>
        <Input className="min-h-11" id={id + "memo"} name="grantmemo" maxLength={500} />
      </FormField>
    </Editor>
  );
}

export function PersonActions({
  person,
  today,
  ...options
}: Props & Pick<ComponentProps<typeof LeaveForm>, "hourly" | "attendance" | "types">) {
  const opening = person.grants.length < 2 && person.grants.every((g) => g.source === "opening");
  return (
    <>
      <LeaveForm
        limit={person.limit}
        holidays={person.holidays}
        company={{ person, today }}
        {...options}
      />
      <Grant person={person} today={today} />
      {opening && <Opening people={[person]} today={today} />}
    </>
  );
}

export function Cancel({
  grantId,
  employeeId,
  date,
}: {
  grantId?: string;
  employeeId: string;
  date: CalendarDate;
}) {
  const id = useId();
  const title = grantId ? "付与を取り消す" : "取得を取り消す";
  return (
    <Editor
      kind={grantId ? "cancel" : "cancelUse"}
      label="取消"
      submit={title}
      description={(grantId ? "基準日 " : "取得日 ") + formatDate(date)}
    >
      <input type="hidden" name="id" value={grantId} />
      <input type="hidden" name="employee" value={employeeId} />
      <input type="hidden" name="date" value={date} />
      <FormField label="取消理由" htmlFor={id} required>
        <Input className="min-h-11" id={id} name="reason" required maxLength={500} />
      </FormField>
    </Editor>
  );
}
