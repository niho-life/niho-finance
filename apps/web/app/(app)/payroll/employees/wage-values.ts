import { attendanceClock } from "@niho-finance/payroll";
import { formatYenInput } from "@niho-finance/ledger";
export interface WageFieldsValue {
  payType: "monthly" | "hourly" | "daily";
  unitPay: string;
  dailyWorkMinutes: string;
  commuteDaily: boolean;
  basePay: string;
  commuteAllowance: string;
}

export function wageDefaults(employee?: {
  payType: WageFieldsValue["payType"];
  unitPay: bigint | null;
  dailyWorkMinutes: number | null;
  commuteDaily: boolean;
}) {
  return {
    payType: employee?.payType ?? "monthly",
    unitPay: employee?.unitPay ? formatYenInput(employee.unitPay) : "",
    dailyWorkMinutes: employee?.dailyWorkMinutes ? attendanceClock(employee.dailyWorkMinutes) : "",
    commuteDaily: employee?.commuteDaily ?? false,
  };
}

export function wageInput(value: WageFieldsValue) {
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(value.dailyWorkMinutes.normalize("NFKC").trim());
  return {
    ...value,
    dailyWorkMinutes:
      value.payType === "monthly" ? null : clock ? Number(clock[1]) * 60 + Number(clock[2]) : "",
  };
}
