import { SettingsError } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { fieldText, workdayFromForm } from "./time";

export function readChange(
  workDate: CalendarDate,
  expectedRevision: number,
  form: FormData,
  working = false,
) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    throw new SettingsError("画面を読み込み直してください");
  try {
    return {
      workDate,
      expectedRevision,
      after: workdayFromForm(workDate, form, working),
      reason: fieldText(form.get("reason")),
    };
  } catch {
    throw new SettingsError("勤務日・出勤・退勤・休憩の時刻を確認してください");
  }
}
