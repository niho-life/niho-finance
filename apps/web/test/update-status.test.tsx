import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Version } from "@/app/(app)/settings/company/version";
import { readUpdateStatus, updateAction } from "@/lib/update-status";

const value = {
  version: "1.2.3",
  checkedAt: "2027-01-02T16:00:00.000Z",
  appliedAt: "2027-01-01T16:00:00.000Z",
  unapplied: null,
  reason: null,
};
const now = Date.parse(value.checkedAt);

it("更新結果はサイズと形式を確かめ、未来の日付や外部へのリンクを読まない", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "update-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "update.json");
  const read = () => readUpdateStatus(dir, now);
  expect(await read()).toBe("invalid");
  for (const invalid of [
    "{",
    JSON.stringify({ version: "1.2.3" }),
    ...[
      { version: "x".repeat(30) },
      { version: "1.2.3<script>" },
      { unapplied: "1.2.3".repeat(300) },
      { reason: "sudo example" },
      { checkedAt: "2027-02-30T00:00:00.000Z" },
      { checkedAt: "2027-01-02T16:00:00.001Z" },
      { appliedAt: "2027-01-03T00:00:00.000Z" },
      { command: "example" },
    ].map((change) => JSON.stringify({ ...value, ...change })),
  ]) {
    writeFileSync(path, invalid);
    expect(await read()).toBe("invalid");
  }
  writeFileSync(path, JSON.stringify(value));
  expect(await read()).toEqual(value);
  rmSync(path);
  writeFileSync(join(dir, "other"), JSON.stringify(value));
  symlinkSync("other", path);
  expect(await read()).toBe("invalid");
});

it("署名した本番の版だけに確認日と更新日を日本時間で出す", async ({ onTestFinished }) => {
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("NIHO_FINANCE_BACKUP_STATUS_DIR", "/storage/status");
  vi.stubEnv("NIHO_FINANCE_ENV", "prod");
  vi.stubEnv("NIHO_FINANCE_MANAGED_UPDATE", undefined);
  expect(await readUpdateStatus()).toBeNull();
  vi.stubEnv("NIHO_FINANCE_MANAGED_UPDATE", "1");
  vi.stubEnv("NIHO_FINANCE_ENV", "local");
  expect(await readUpdateStatus()).toBeNull();
  const show = (status: Awaited<ReturnType<typeof readUpdateStatus>>) =>
    renderToStaticMarkup(<Version status={status} />);
  expect(show(null)).not.toContain("最終確認日");
  expect(show(value)).toContain("バージョン 1.2.3");
  expect(show(value)).toContain("最終確認日 2027/01/03");
  expect(show(value)).toContain("最終更新日 2027/01/02");
  expect(show("invalid")).toContain("最終確認日 —");
});

it("3日経過・失敗・未適用のどれでも次の操作を1つだけ出す", () => {
  const boundary = now + 3 * 86400000;
  expect(updateAction(null, boundary)).toBeUndefined();
  expect(updateAction(value, boundary - 1)).toBeUndefined();
  expect(updateAction(value, boundary)?.status).toBe("3日以上未確認");
  expect(updateAction("invalid", now)?.status).toBe("更新失敗");
  expect(updateAction({ ...value, reason: "expired" }, boundary)?.status).toBe(
    "最新か確かめられません",
  );
  expect(updateAction({ ...value, unapplied: "1.2.4", reason: "migration" }, now)).toEqual({
    title: "安全の更新 1.2.4",
    status: "移行を含む更新",
    label: "sudo niho-office update 1.2.4",
  });
  for (const reason of [
    "manual",
    "series",
    "rollback",
    "interrupted",
    "failed",
    "expired",
  ] as const) {
    const label = updateAction({ ...value, reason, unapplied: "1.2.4" }, now)?.label;
    expect(label).toBe(
      {
        manual: "sudo niho-office update 1.2.4",
        series: "sudo niho-office update 1.2.4",
        rollback: "sudo niho-office update 1.2.4",
        interrupted: "sudo niho-office update",
        failed: "sudo niho-office update --check",
        expired: "配布元へ確認",
      }[reason],
    );
  }
  expect(updateAction(value, boundary)?.label).toBe("sudo niho-office update --check");
  expect(updateAction({ ...value, reason: "configuration" }, boundary)?.label).toBe(
    "sudo niho-office compose up -d",
  );
});
