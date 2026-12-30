"use client";
import { useState, type ReactNode } from "react";
import { statutoryLeave, leaveExpiry } from "@niho-finance/payroll";
import { isCalendarDate } from "@niho-finance/ledger";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select } from "@/components/ui/form";
import { Sheet } from "@/components/ui/sheet";
import { useSave } from "@/components/attendance/use-save";
import { saveLeave } from "./actions";
import type { Person, LeaveData } from "./data";

type Kind = Parameters<typeof saveLeave>[0];
function Editor({
  kind,
  label,
  children,
  primary = false,
}: {
  kind: Kind;
  label: string;
  children: ReactNode;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { save, pending, error } = useSave();
  const close = () => {
    if (!pending) setOpen(false);
  };
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Sheet
        open={open}
        title={label}
        onClose={close}
        wide={kind === "opening" || kind === "batch"}
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            save(
              () => saveLeave(kind, form),
              () => setOpen(false),
            );
          }}
        >
          <fieldset disabled={pending} className="grid min-w-0 gap-4">
            {children}
          </fieldset>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          <Button
            type="submit"
            variant={kind === "cancel" ? "danger" : "primary"}
            disabled={pending}
          >
            {kind === "cancel"
              ? "付与を取り消す"
              : kind === "settings"
                ? "設定を保存する"
                : "登録する"}
          </Button>
        </form>
      </Sheet>
    </>
  );
}

function Days({
  name,
  label,
  value,
  required = false,
}: {
  name: string;
  label: string;
  value?: number;
  required?: boolean;
}) {
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      {label}
      <Input
        className="min-w-0"
        name={name}
        type="number"
        step="0.5"
        min="0"
        defaultValue={value}
        required={required}
      />
    </label>
  );
}

function Proposal({ person }: { person: Person }) {
  const p = person.proposal!;
  const [annual, setAnnual] = useState("");
  const [included, setIncluded] = useState(true);
  const days = statutoryLeave(
    p.round,
    p.weekdays,
    p.weeklyMinutes,
    annual ? Number(annual) : undefined,
  );
  const rate = person.attendance;
  const percent = rate?.rate ?? null;
  return (
    <section className="grid min-w-0 gap-2 break-all border-b border-border pb-3">
      <Checkbox
        label={person.name}
        name={person.id + "include"}
        checked={included}
        onChange={(e) => setIncluded(e.currentTarget.checked)}
      />
      <input type="hidden" name="row" value={person.id} />
      <input type="hidden" name={person.id + "employee"} value={person.id} />
      <input type="hidden" name={person.id + "base"} value={p.baseOn} />
      <input type="hidden" name={person.id + "statutory"} value={days} />
      <p>
        {p.baseOn}・第 {p.round} 回・法定 {days} 日
      </p>
      <p>
        週 {p.weekdays} 日・{Math.floor(p.weeklyMinutes / 60)} 時間 {p.weeklyMinutes % 60} 分
      </p>
      <p>
        出勤率 {percent !== null ? percent + "%" : ""}{" "}
        {rate?.complete && percent !== null ? "" : "記録なし"}{" "}
        {percent !== null && percent < 80 ? "・8 割未満" : ""}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm">
          所定労働日数
          <Select
            name={person.id + "annual"}
            value={annual}
            onChange={(e) => setAnnual(e.currentTarget.value)}
          >
            <option value="">週 {p.weekdays} 日</option>
            {[
              [169, 216],
              [121, 168],
              [73, 120],
              [48, 72],
            ].map(([min, max]) => (
              <option key={min} value={min}>
                年 {min}〜{max} 日
              </option>
            ))}
          </Select>
        </label>
        <Days
          key={annual}
          name={person.id + "days"}
          label="付与日数"
          value={days}
          required={included}
        />
      </div>
    </section>
  );
}

export function ListActions({ data }: { data: LeaveData }) {
  const [common, setCommon] = useState(!!data.monthDay);
  const active = data.rows.filter((row) => row.active);
  const empty = !data.rows.some((row) => row.grants.length);
  return (
    <>
      {data.waiting > 0 && (
        <span id="grants">
          <Editor kind="batch" label={data.waiting + " 人に付与する"} primary={!empty}>
            {active
              .filter((row) => row.due)
              .map((row) => (
                <Proposal key={row.id} person={row} />
              ))}
          </Editor>
        </span>
      )}
      {active.length > 0 && (
        <Editor kind="opening" label="残日数を登録" primary={empty}>
          {active.map((person) => (
            <section className="grid gap-2" key={person.id}>
              <h3 className="font-bold break-all">{person.name}</h3>
              {["前年", "今年"].map((year) => {
                const key = person.id + year;
                return (
                  <div className="grid gap-2 sm:grid-cols-3" key={key}>
                    <input type="hidden" name="row" value={key} />
                    <input type="hidden" name={key + "employee"} value={person.id} />
                    <label className="grid min-w-0 gap-1 text-sm">
                      {year}の基準日
                      <Input className="min-w-0" type="date" name={key + "base"} max={data.today} />
                    </label>
                    <Days name={key + "days"} label="残日数" />
                    {year === "今年" && <Days name={key + "used"} label="取得日数" />}
                  </div>
                );
              })}
            </section>
          ))}
        </Editor>
      )}
      <Editor kind="settings" label="付与日を設定する">
        <label>
          付与日
          <Select
            name="mode"
            value={common ? "common" : "hire"}
            onChange={(e) => setCommon(e.currentTarget.value === "common")}
          >
            <option value="hire">入社日ごと</option>
            <option value="common">全員同じ日</option>
          </Select>
        </label>
        {common && (
          <label>
            月日
            <Input
              name="monthDay"
              defaultValue={data.monthDay ?? "04-01"}
              pattern="[0-9]{2}-[0-9]{2}"
              required
            />
          </label>
        )}
      </Editor>
    </>
  );
}

export function PersonActions({ person, today }: { person: Person; today: string }) {
  const [base, setBase] = useState(today);
  return (
    <>
      <Editor kind="use" label="取得を登録" primary>
        <input type="hidden" name="employee" value={person.id} />
        <label>
          取得日
          <Input type="date" name="date" defaultValue={today} max={today} required />
        </label>
        <label>
          取得日数
          <Select name="leave">
            <option value="day">1 日</option>
            <option value="half">半日</option>
          </Select>
        </label>
      </Editor>
      <Editor kind="grant" label="付与を登録">
        <input type="hidden" name="row" value="grant" />
        <input type="hidden" name="grantemployee" value={person.id} />
        <label>
          基準日
          <Input
            name="grantbase"
            type="date"
            max={today}
            required
            value={base}
            onChange={(e) => setBase(e.currentTarget.value)}
          />
        </label>
        <Days label="付与日数" name="grantdays" required />
        <Days label="法定日数" name="grantstatutory" />
        <Checkbox label="分割前倒し" name="grantadvance" />
        <label>
          期限
          <Input
            type="date"
            name="grantexpires"
            min={isCalendarDate(base) ? leaveExpiry(base) : undefined}
            key={base}
            defaultValue={isCalendarDate(base) ? leaveExpiry(base) : ""}
          />
        </label>
        <label>
          メモ
          <Input name="grantmemo" maxLength={500} />
        </label>
      </Editor>
    </>
  );
}

export function Cancel({ id, baseOn }: { id: string; baseOn: string }) {
  return (
    <Editor kind="cancel" label="取消">
      <input type="hidden" name="id" value={id} />
      <p>基準日 {baseOn}</p>
      <label>
        取消理由
        <Input name="reason" required maxLength={500} />
      </label>
    </Editor>
  );
}
