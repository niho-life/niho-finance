"use client";
import { useId, useState } from "react";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { increasedLeaveShortage, leaveBalance, leaveExpiry } from "@niho-finance/payroll";
import { Checkbox, FormField, Input, Select } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { formatDate } from "@/lib/format";
import type { Person } from "./data";
import { Days, Editor } from "./editor";
import { Opening } from "./opening";
import { balanceMetrics } from "./summary";

type Props = { person: Person; today: CalendarDate };

function Use({ person, today }: Props) {
  const id = useId();
  const [date, setDate] = useState<string>(today);
  const [half, setHalf] = useState(false);
  const uses = [...person.history, ...person.pending].filter((h) => h.date !== date);
  const shortage = isCalendarDate(date)
    ? increasedLeaveShortage(
        person,
        leaveBalance(
          person.grants,
          [...uses, { date, days: half ? 0.5 : 1 }],
          today,
          [date, ...uses.map((u) => u.date)].sort().at(-1),
        ),
      )
    : undefined;
  const blocked =
    shortage &&
    (person.next && date >= person.next
      ? "次の付与の後に申請してください"
      : person.pending.some((p) => p.date === shortage.date)
        ? formatDate(shortage.date) + " の有給休暇が不足します"
        : null);
  return (
    <Editor
      kind="use"
      label="取得を登録"
      primary
      disabled={!!blocked}
      submit={shortage ? "前借りで登録する" : "登録する"}
    >
      <input type="hidden" name="employee" value={person.id} />
      <p className="text-sm">
        {balanceMetrics(person)
          .map((metric) => metric.join(" "))
          .join("・")}
      </p>
      <FormField label="日付" htmlFor={id} required>
        <Input
          className="min-h-11 min-w-0"
          id={id}
          type="date"
          name="date"
          max={person.limit}
          required
          value={date}
          onChange={(e) => setDate(e.currentTarget.value)}
        />
      </FormField>
      <FormField label="取得日数" htmlFor={id + "leave"}>
        <Select
          className="min-h-11"
          id={id + "leave"}
          name="leave"
          value={half ? "half" : "day"}
          onChange={(e) => setHalf(e.currentTarget.value === "half")}
        >
          <option value="day">1 日</option>
          <option value="half">半日</option>
        </Select>
      </FormField>
      {blocked ? (
        <p className="text-sm text-danger">{blocked}</p>
      ) : (
        shortage && (
          <>
            <input type="hidden" name="advance" value="1" />
            <p className="text-sm text-danger">
              {formatDate(shortage.date)}・{shortage.days} 日の前借りになります
            </p>
          </>
        )
      )}
    </Editor>
  );
}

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

export function PersonActions({ person, today }: Props) {
  const opening = person.grants.length < 2 && person.grants.every((g) => g.source === "opening");
  return (
    <>
      <Use person={person} today={today} />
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
