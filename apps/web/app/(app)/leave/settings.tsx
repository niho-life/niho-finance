"use client";
import { useId, useState } from "react";
import { dateParts, lastDayOfMonth } from "@niho-finance/ledger";
import { Button } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { FormField, Select, Input, Checkbox } from "@/components/ui/form";
import { HoursFields } from "../attendance/settings/fields";
import { Editor } from "./editor";
import type { LeaveData } from "./data";

export function LeaveSettings({ data }: { data: LeaveData }) {
  const id = useId();
  const [common, setCommon] = useState(!!data.monthDay);
  const [month, setMonth] = useState(Number(data.monthDay?.slice(0, 2) ?? 4));
  const [day, setDay] = useState(Number(data.monthDay?.slice(3) ?? 1));
  const last = dateParts(lastDayOfMonth(2000, month)).day;
  const { settings } = data;
  const [added, setAdded] = useState(0);
  return (
    <Editor
      kind="settings"
      label="休暇の設定"
      submit="設定を保存する"
      onOpenChange={() => setAdded(0)}
    >
      <FormField htmlFor={id} label="付与日">
        <Select
          id={id}
          className="min-h-11"
          name="mode"
          value={common ? "common" : "hire"}
          onChange={(e) => setCommon(e.currentTarget.value === "common")}
        >
          <option value="hire">入社日ごと</option>
          <option value="common">全員同じ日</option>
        </Select>
      </FormField>
      {common && (
        <div className="grid grid-cols-2 gap-3">
          <FormField label="月" htmlFor={id + "month"}>
            <Select
              id={id + "month"}
              className="min-h-11"
              name="month"
              value={month}
              onChange={(e) => {
                const value = Number(e.currentTarget.value);
                setMonth(value);
                setDay(Math.min(day, dateParts(lastDayOfMonth(2000, value)).day));
              }}
            >
              {Array.from({ length: 12 }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}月
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="日" htmlFor={id + "day"}>
            <Select
              id={id + "day"}
              className="min-h-11"
              name="day"
              value={day}
              onChange={(e) => setDay(Number(e.currentTarget.value))}
            >
              {Array.from({ length: last }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}日
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      )}
      <div className="flex items-center gap-1">
        <Checkbox
          name="hourly"
          label="時間単位の有給休暇"
          defaultChecked={data.hourlyLeaveEnabled}
        />
        <InfoButton label="時間単位の有給休暇">
          労使協定を結んだ会社だけが利用できます。年 5 日分までです。
        </InfoButton>
      </div>
      {!data.attendanceEnabled && (
        <>
          <h3 className="font-bold">所定労働</h3>
          <HoursFields
            hours={{
              ...settings,
              startMinutes: settings.workStartMinutes,
              endMinutes: settings.workEndMinutes,
            }}
          />
        </>
      )}
      <h3 className="font-bold">特別休暇</h3>
      {[...(data.specialTypes ?? []), ...Array.from({ length: added }, () => null)].map(
        (type, index) => {
          const key = "special" + index;
          return (
            <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3" key={key}>
              <input type="hidden" name="special" value={key} />
              <input type="hidden" name={key + "id"} value={type?.id ?? ""} />
              <FormField label="名称" htmlFor={id + key} required>
                <Input
                  id={id + key}
                  name={key + "name"}
                  maxLength={40}
                  required
                  defaultValue={type?.name}
                />
              </FormField>
              <div className="grid grid-cols-2 gap-2">
                <FormField label="賃金" htmlFor={id + key + "paid"}>
                  <Select
                    id={id + key + "paid"}
                    name={key + "paid"}
                    defaultValue={type?.paid === false ? "unpaid" : "paid"}
                  >
                    <option value="paid">有給</option>
                    <option value="unpaid">無給</option>
                  </Select>
                </FormField>
                <FormField label="年間上限（日）" htmlFor={id + key + "limit"}>
                  <Input
                    className="min-w-0"
                    id={id + key + "limit"}
                    name={key + "limit"}
                    type="number"
                    min={1}
                    max={366}
                    defaultValue={type?.annualLimit ?? ""}
                  />
                </FormField>
              </div>
              {type ? (
                <Checkbox name={key + "active"} label="利用" defaultChecked={type.active} />
              ) : (
                <input type="hidden" name={key + "active"} value="on" />
              )}
            </div>
          );
        },
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          className="min-h-11"
          onClick={() => setAdded(added + 1)}
        >
          特別休暇を追加
        </Button>
        {added > 0 && (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            onClick={() => setAdded(added - 1)}
          >
            追加を取り消す
          </Button>
        )}
      </div>
    </Editor>
  );
}
