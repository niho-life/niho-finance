"use client";

import { useId } from "react";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";

import { commuteDisplay, payTypeDefaults, type WageFieldsValue } from "./wage-values";
export function WageFields({
  value,
  change,
  officer,
  error,
}: {
  value: WageFieldsValue;
  change: (patch: Partial<WageFieldsValue>) => void;
  officer: boolean;
  error?: (field: string) => string | undefined;
}) {
  const id = useId();
  const variable = !officer && value.payType !== "monthly";
  const commute = commuteDisplay(value);
  const vehicle = value.commuteMethod === "vehicle" || value.commuteMethod === "both";
  const transit = value.commuteMethod === "transit" || value.commuteMethod === "both";
  const fee = (key: "commuteFare" | "commuteParking" | "commuteToll", label: string) => (
    <FormField
      label={label}
      htmlFor={id + key}
      required={key === "commuteFare"}
      error={error?.(key)}
    >
      <MoneyInput
        id={id + key}
        value={value[key]}
        onValueChange={(amount) => change({ [key]: amount })}
      />
    </FormField>
  );
  return (
    <>
      {!officer && (
        <FormField label="給与形態" htmlFor={id + "-type"} error={error?.("payType")}>
          <Select
            id={id + "-type"}
            value={value.payType}
            onChange={(event) => {
              const payType = event.currentTarget.value as WageFieldsValue["payType"];
              change({ ...payTypeDefaults(), payType, basePay: "", commuteAllowance: "" });
            }}
          >
            <option value="monthly">月給</option>
            <option value="daily">日給</option>
            <option value="hourly">時給</option>
          </Select>
        </FormField>
      )}
      {variable && (
        <>
          <FormField
            label={value.payType === "hourly" ? "時給（円）" : "日給（円）"}
            htmlFor={id + "-unit"}
            required
            error={error?.("unitPay")}
          >
            <MoneyInput
              id={id + "-unit"}
              value={value.unitPay}
              onValueChange={(unitPay) => change({ unitPay })}
              required
            />
          </FormField>
          <FormField
            label="1 日の所定労働時間"
            htmlFor={id + "-minutes"}
            required
            error={error?.("dailyWorkMinutes")}
          >
            <Input
              id={id + "-minutes"}
              placeholder="8:00"
              required
              value={value.dailyWorkMinutes}
              onChange={(event) => change({ dailyWorkMinutes: event.currentTarget.value })}
            />
          </FormField>
        </>
      )}
      <FormField
        label={officer ? "役員報酬（円）" : variable ? "1 か月の見込み額（円）" : "基本給（円）"}
        help={
          variable ? "資金繰りと労働保険の見込みに使います。支給額は勤怠から計算します" : undefined
        }
        htmlFor={id + "-base"}
        required
        error={error?.("basePay")}
      >
        <MoneyInput
          id={id + "-base"}
          value={value.basePay}
          onValueChange={(basePay) => change({ basePay })}
          required
        />
      </FormField>
      {variable && (
        <FormField label="通勤手当の単位" htmlFor={id + "-daily"} error={error?.("commuteDaily")}>
          <Select
            id={id + "-daily"}
            value={String(value.commuteDaily)}
            onChange={(event) =>
              change({ commuteDaily: event.currentTarget.value === "true", commuteAllowance: "" })
            }
          >
            <option value="false">月額</option>
            <option value="true">1 日あたり</option>
          </Select>
        </FormField>
      )}
      <FormField
        label="通勤手当（円）"
        htmlFor={id + "-commute"}
        error={error?.("commuteAllowance")}
      >
        <MoneyInput
          id={id + "-commute"}
          value={value.commuteAllowance}
          onValueChange={(commuteAllowance) => change({ commuteAllowance })}
        />
      </FormField>
      <FormField label="通勤の方法" htmlFor={id + "-method"} error={error?.("commuteMethod")}>
        <Select
          id={id + "-method"}
          value={value.commuteMethod}
          onChange={(event) =>
            change({ commuteMethod: event.currentTarget.value as WageFieldsValue["commuteMethod"] })
          }
        >
          <option value="unset">未設定</option>
          <option value="transit">交通機関</option>
          <option value="vehicle">車・自転車</option>
          <option value="both">両方</option>
        </Select>
      </FormField>
      {transit && fee("commuteFare", "運賃（月額・円）")}
      {vehicle && (
        <>
          <FormField
            label="片道の距離（km）"
            htmlFor={id + "-km"}
            required
            error={error?.("commuteKm")}
          >
            <Input
              id={id + "-km"}
              inputMode="decimal"
              value={value.commuteKm}
              onChange={(event) => change({ commuteKm: event.currentTarget.value })}
              required
            />
          </FormField>
          {fee("commuteParking", "駐車場の料金（月額・円）")}
          {fee("commuteToll", "有料道路の料金（月額・円）")}
        </>
      )}
      {commute && (
        <p
          className={`text-sm break-words sm:col-span-2 ${commute.warning ? "text-danger" : "text-muted"}`}
          aria-live="polite"
        >
          {commute.text}
        </p>
      )}
    </>
  );
}
