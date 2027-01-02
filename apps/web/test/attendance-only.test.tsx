import type * as OwnDeclaration from "../lib/own/declaration";
import { attendance as uiAttendance } from "@/features/attendance";
vi.mock("@/features", () => ({
  get features() {
    return [uiAttendance];
  },
}));
import { attendance as dbAttendance } from "../../../packages/db/src/features/attendance";
vi.mock("../../../packages/db/src/features", () => ({
  get features() {
    return [dbAttendance];
  },
}));
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
  itemsInUse,
  NAV_ITEMS,
  sectionTabs,
  SETTINGS_NAV_ITEM,
} from "@/components/app-shell/nav-items";
import { wizardSteps } from "@/app/setup/steps";
import Home from "@/app/(app)/page";
import Actions from "@/app/(app)/actions/page";
import Settings from "@/app/(app)/settings/page";
import More from "@/app/(app)/more/page";
import { loadFeatureRows } from "@/app/(app)/settings/features/rows";
import { runScheduledTick } from "@/lib/jobs/tick";
import { type PrismaClient } from "@niho-finance/db";

const own = vi.hoisted(() => ({ manifest: null as { version: string; contract: number } | null }));
vi.mock("@/lib/own/declaration", async (original) => ({
  ...(await original<typeof OwnDeclaration>()),
  release: () => own,
}));

vi.mock("@/lib/data", () => ({
  db: () => ({}),
  loadNavigationFeatures: () => ({
    attendance: true,
    paidLeave: true,
    books: false,
    payroll: false,
    invoicing: false,
  }),
  loadCompanyFeatures: () => ({
    attendance: true,
    paidLeave: true,
    books: false,
    payroll: false,
    invoicing: false,
    chatNotifications: true,
    externalApi: true,
  }),
}));
vi.mock("@/lib/authz", async (original) => ({
  ...(await original<object>()),
  currentUser: () => ({
    name: "例",
    role: "owner",
    state: "registered",
    email: "a@example.invalid",
  }),
  payrollVisibility: () => ({ payrollDetail: true }),
}));
vi.mock("@/lib/shell", () => ({
  requireSetupReady: () => {},
  loadShell: () => ({ today: "2026-01-02" }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({}),
}));
vi.mock("@/lib/actions", () => ({
  loadActions: () => ({
    total: 1,
    counts: { record: 0, deadline: 0, sales: 0, payment: 1 },
    waiting: [],
    items: [
      {
        key: "attendance-correction:example",
        kind: "waiting",
        category: "payment",
        date: "2026-01-01",
        title: "勤怠修正",
        partner: "例",
        status: "勤怠修正の承認待ち",
        label: "申請を確認",
        href: "/me/attendance/corrections/example?from=actions",
      },
    ],
  }),
}));
vi.mock("@/lib/jobs/backup-export", () => ({
  backupExportJob: () => Promise.resolve({ tables: 1 }),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  getPrismaClient: () => ({}),
  hasWebhooks: () => Promise.resolve(false),
  claimScheduledJobSlot: (_db: unknown, route: string) => Promise.resolve(route === "backup"),
  getCompany: () => ({ name: "例" }),
  getChatSettings: () => ({}),
  countActiveIntegrations: () => 0,
  countUsers: () => ({ active: 1 }),
  getDefaultExpenseApprover: () => null,
  countOpenFeatureWork: () => ({}),
}));
it("勤怠だけの入口と初期設定", async () => {
  const flags = {
    attendance: true,
    paidLeave: true,
    books: false,
    payroll: false,
    invoicing: false,
  };
  const nav = [...itemsInUse(NAV_ITEMS, flags), SETTINGS_NAV_ITEM];
  expect(nav.map((item) => item.label)).toEqual(["要対応", "勤怠", "設定"]);
  expect(wizardSteps().map((item) => item.step)).toEqual(["company"]);

  await expect(Home()).rejects.toHaveProperty("digest", "NEXT_REDIRECT;replace;/attendance;307;");
  const more = renderToStaticMarkup(await More());
  // 勤怠 is a tab here: その他 has only the person and 設定.
  expect(more).toContain("設定");
  expect(more).not.toMatch(/勤怠|検索|証憑|書き出し|給与/);
  expect(sectionTabs(flags).map((item) => item.label)).toEqual(["要対応", "勤怠"]);
});
it("使う機能と設定の項目を絞る", async () => {
  const rows = await loadFeatureRows({} as PrismaClient);
  expect(rows.map((row) => row.key)).toEqual([
    "paidLeave",
    "attendance",
    "chatNotifications",
    "externalApi",
  ]);
  const html = renderToStaticMarkup(await Settings());
  expect(
    [...html.matchAll(/<span class="font-bold">([^<]+)<\/span>/gu)].map((match) => match[1]),
  ).toEqual([
    "使う機能",
    "会社情報",
    "利用者",
    "チャットへの通知",
    "外部連携",
    "監査ログ",
    "書き出しとバックアップ",
  ]);
});

it("会社専用の部分があるときは設定から処理結果を開ける", async () => {
  own.manifest = { version: "1.0.0", contract: 2 };
  try {
    const html = renderToStaticMarkup(await Settings());
    expect(html).toContain('href="/settings/own"');
    expect(html).toContain("会社専用の部分");
  } finally {
    own.manifest = null;
  }
});

it("要対応は勤怠の行を共通の表示で開く", async () => {
  const html = renderToStaticMarkup(
    await Actions({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
  );
  expect(html).toContain("勤怠修正の承認待ち");
  expect(html).toContain("/me/attendance/corrections/example");
  expect(html).toContain("支払");
  expect(html).toContain("申請");
  expect(html).not.toMatch(/証憑を預ける|明細を取り込む|請求・入金/);
});

it("帳簿が無くても毎日の控えを取る", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const response = await runScheduledTick("jobs@example.invalid", new Date("2026-01-01T18:00:00Z"));
  const { ok, jobs } = (await response.json()) as { ok: boolean; jobs: { route: string }[] };
  expect(ok).toBe(true);
  expect(jobs.find(({ route }) => route === "backup")).toMatchObject({
    ok: true,
    summary: { tables: 1 },
  });
});
