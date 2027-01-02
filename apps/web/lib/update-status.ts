import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { appEnv } from "./env";

const version = z
  .string()
  .max(29)
  .regex(/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/);
const date = z.iso.datetime({ precision: 3 }).nullable();
const messages = {
  expired: "最新か確かめられません",
  failed: "更新失敗",
  configuration: "構成の不一致",
  interrupted: "復旧待ち",
  rollback: "前の版に復旧",
  series: "別系統の版",
  interface: "接続仕様の不一致",
  feature: "機能構成の不一致",
  source: "更新元の対象外",
  migration: "移行を含む更新",
  manual: "未適用",
};
const status = z.strictObject({
  version,
  checkedAt: date,
  appliedAt: date,
  unapplied: version.nullable(),
  reason: z
    .custom<keyof typeof messages>((key) => typeof key === "string" && Object.hasOwn(messages, key))
    .nullable(),
});

export async function readUpdateStatus(
  dir = process.env.NIHO_FINANCE_MANAGED_UPDATE === "1" && process.env.NIHO_FINANCE_ENV === "prod"
    ? appEnv().NIHO_FINANCE_BACKUP_STATUS_DIR
    : undefined,
  now = Date.now(),
) {
  if (!dir) return null;
  try {
    const file = await open(
      join(dir, "update.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1024) return "invalid" as const;
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== bytes.length) return "invalid" as const;
      const value = status.parse(JSON.parse(bytes.toString("utf8")));
      for (const time of [value.checkedAt, value.appliedAt])
        if (time && Date.parse(time) > now) return "invalid" as const;
      return value;
    } finally {
      await file.close();
    }
  } catch {
    return "invalid" as const;
  }
}

export type UpdateStatus = Awaited<ReturnType<typeof readUpdateStatus>>;

export function updateAction(value: UpdateStatus, now = Date.now()) {
  if (!value) return;
  const update = value === "invalid" ? null : value;
  const reason = update ? update.reason : "failed";
  const stale = !update?.checkedAt || now - Date.parse(update.checkedAt) >= 3 * 86400000;
  if (!reason && !stale && !update?.unapplied) return;
  let label = "sudo niho-office update";
  if (reason === "configuration") label = "sudo niho-office compose up -d";
  else if (reason === "expired") label = "配布元へ確認";
  else if (reason === "failed" || (!reason && stale)) label += " --check";
  else if (
    update?.unapplied &&
    ["manual", "migration", "series", "rollback"].includes(reason ?? "")
  )
    label += " " + update.unapplied;
  return {
    title: update?.unapplied ? `安全の更新 ${update.unapplied}` : "安全の更新",
    status: reason ? messages[reason] : stale ? "3日以上未確認" : "未適用",
    label,
  };
}
