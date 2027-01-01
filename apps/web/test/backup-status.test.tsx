import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DailyBackups } from "@/app/(app)/settings/export/_components/daily-backups";
import { readBackupStatus } from "@/lib/backup/status";

it("毎日の控えは状態の場所がある場合だけ表示する", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "status-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const show = async (path = dir) =>
    renderToStaticMarkup(<DailyBackups status={await readBackupStatus(path)} />);
  expect(await show("")).toBe("");
  expect(await show()).toContain("まだありません");
  expect(await show()).toContain("未設定");
  const since = "2027-01-01T01:00:00Z";
  writeFileSync(join(dir, "local.json"), JSON.stringify({ lastAt: since, lastName: "example" }));
  writeFileSync(
    join(dir, "offsite.json"),
    JSON.stringify({
      since,
      lastAt: null,
      lastName: null,
      failedAt: since,
      failure: "denied",
      keyOnServer: true,
    }),
  );
  const html = await show();
  expect(html).toContain("2027/01/01 10:00");
  expect(html).toContain("書き込み権限がありません");
  expect(html).toContain("このサーバーから消すか差し替えられる設定です");
  expect(html).toContain("復元の鍵が未確認です");
  expect(html).not.toContain("復元の鍵がサーバーに残っています");
  writeFileSync(
    join(dir, "offsite.json"),
    JSON.stringify({
      since,
      lastAt: since,
      lastName: "example",
      failedAt: null,
      failure: null,
      keyOnServer: true,
      keyConfirmed: true,
      protected: true,
    }),
  );
  const confirmed = await show();
  expect(confirmed).toContain("復元の鍵がサーバーに残っています");
  expect(confirmed).not.toContain("未確認");
  expect(confirmed).not.toContain("差し替えられる設定");
  expect(html).not.toContain("example");
  writeFileSync(join(dir, "local.json"), "{");
  writeFileSync(join(dir, "offsite.json"), JSON.stringify({ since: "bad" }));
  expect((await show()).match(/確認できない/g)).toHaveLength(2);
});
