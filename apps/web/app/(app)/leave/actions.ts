"use server";
import {
  getPrismaClient,
  requestLeave,
  previewLeaveRequest,
  registerLeaveGrants,
  registerLeaveUse,
  cancelLeaveGrant,
  cancelLeaveUse,
  saveLeaveMonthDay,
  SettingsError,
} from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { attempt, parseId, formValues } from "@/lib/action-result";
import { readHours } from "@/components/attendance/time";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { advanceText } from "./summary";

export async function saveLeave(
  kind: "grant" | "opening" | "batch" | "cancel" | "cancelUse" | "use" | "settings",
  form: FormData,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    const db = getPrismaClient();
    const get = (key: string) => {
      const value = form.get(key);
      return typeof value === "string" ? value : "";
    };
    const number = (key: string) => (get(key) ? Number(get(key)) : NaN);
    switch (kind) {
      case "settings": {
        const monthDay =
          get("mode") === "common"
            ? [get("month"), get("day")].map((v) => v.padStart(2, "0")).join("-")
            : null;
        const hours = form.has("start") ? readHours(form) : null;
        await saveLeaveMonthDay(
          db,
          actor,
          monthDay,
          hours
            ? {
                workStartMinutes: hours.startMinutes,
                workEndMinutes: hours.endMinutes,
                breakMinutes: hours.breakMinutes,
                weekdays: hours.weekdays,
              }
            : undefined,
          form.has("hourly"),
          form.getAll("special").map((key) => {
            if (typeof key !== "string") throw new SettingsError("特別休暇を確認してください");
            return {
              id: get(key + "id") ? parseId(get(key + "id")) : undefined,
              name: get(key + "name"),
              paid: get(key + "paid") === "paid",
              annualLimit: get(key + "limit") ? number(key + "limit") : null,
              active: form.has(key + "active"),
            };
          }),
        );
        break;
      }
      case "cancelUse": {
        const date = get("date");
        if (!isCalendarDate(date)) throw new SettingsError("取得日を確認してください");
        await cancelLeaveUse(db, actor, parseId(get("employee")), date, get("reason"));
        break;
      }
      case "cancel":
        await cancelLeaveGrant(db, actor, parseId(get("id")), get("reason"));
        break;
      case "use": {
        const date = get("date");
        if (!isCalendarDate(date)) throw new SettingsError("取得日を確認してください");
        const shortages = await registerLeaveUse(
          db,
          actor,
          parseId(get("employee")),
          date,
          get("leave") === "half" ? "half_paid_leave" : "paid_leave",
          get("advance") === "1",
        );
        revalidatePath("/", "layout");
        return shortages.length
          ? advanceText(shortages) + "を前借りで登録しました"
          : "休暇を登録しました";
      }
      case "grant":
      case "opening":
      case "batch": {
        const rows = form.getAll("row").flatMap((value) => {
          if (typeof value !== "string") throw new SettingsError("付与を確認してください");
          const key = value;
          const baseOn = get(key + "base");
          const used = get(key + "used");
          const amount = get(key + "days");
          if (kind === "opening" && !baseOn && !amount && !used) return [];
          if (kind === "batch" && !form.has(key + "include")) return [];
          if (kind === "opening" && number(key + "days") < 0)
            throw new SettingsError("残日数を確認してください");
          const openingUsed = used ? Number(used) : 0;
          return [
            {
              employeeId: parseId(get(key + "employee")),
              baseOn,
              days: number(key + "days") + openingUsed,
              openingUsed,
              source: kind === "batch" ? "statutory" : kind === "opening" ? "opening" : "manual",
              statutoryDays: get(key + "statutory") ? number(key + "statutory") : null,
              annualDays: get(key + "annual") ? number(key + "annual") : undefined,
              expiresOn: get(key + "expires") || undefined,
              memo: get(key + "memo"),
              advance: form.has(key + "advance"),
            },
          ];
        });
        if (!rows.length) throw new SettingsError("登録する付与を選んでください");
        await registerLeaveGrants(db, actor, rows);
        break;
      }
      default:
        throw new SettingsError("操作を確認してください");
    }
    revalidatePath("/", "layout");
    return "保存しました";
  });
}

export async function previewCompanyLeave(employeeId: string, input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () =>
    previewLeaveRequest(
      getPrismaClient(),
      await selfServiceIdentity(),
      parseId(employeeId),
      input,
      true,
    ),
  );
}

export async function registerCompanyLeave(employeeId: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await requestLeave(
      getPrismaClient(),
      await selfServiceIdentity(),
      parseId(employeeId),
      formValues(form),
      true,
    );
    revalidatePath("/", "layout");
    return "休暇を登録しました";
  });
}
