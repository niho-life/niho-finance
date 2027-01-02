import { state } from "./feature-mocks";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AppShell } from "@/components/app-shell/app-shell";
import { SetupProgressBar } from "@/app/setup/_components/progress";
import Home from "@/app/(app)/page";
import Actions from "@/app/(app)/actions/page";
import Settings from "@/app/(app)/settings/page";
import More from "@/app/(app)/more/page";
import { loadFeatureRows } from "@/app/(app)/settings/features/rows";
import { type ActionItem, type PrismaClient } from "@niho-finance/db";

const labels = (html: string) =>
  [...html.matchAll(/<a [^>]*>(.*?)<\/a>/gu)].map(([, body]) =>
    body!.replace(/<[^>]*>/gu, "").replace(/[01]件?$/u, ""),
  );

export function checkEntrances(
  feature: "expenses" | "invoicing" | "payroll",
  label: string,
  path: string,
  keys: string[],
  item: ActionItem,
) {
  Object.assign(state.flags, {
    payables: feature === "expenses",
    expenseRequests: feature === "expenses",
    invoicing: feature === "invoicing",
    payroll: feature === "payroll",
  });
  state.item = item;
  it("単独構成の入口・設定・初期設定・要対応", async () => {
    const shell = renderToStaticMarkup(
      <AppShell
        branding={{ name: "例", logo: null, color: "#4b9e5e" }}
        companyName="例"
        fiscalYearNo={1}
        features={state.flags}
      >
        {await Home()}
      </AppShell>,
    );
    const [sidebar, mobile] = [
      ...shell.matchAll(/<nav aria-label="メイン"[^>]*>(.*?)<\/nav>/gu),
    ].map((m) => m[1]!);
    expect(labels(sidebar!)).toEqual(["ホーム", "要対応", label, "仕訳の書き出し", "設定"]);
    expect(sidebar).toContain('href="' + path + '"');
    expect(labels(mobile!)).toEqual(["ホーム", "要対応", "その他"]);
    expect(shell).toContain("未渡しの仕訳");
    const more = renderToStaticMarkup(await More());
    expect(more).toContain(label);
    expect(more).toContain("設定");
    const settings = renderToStaticMarkup(await Settings());
    expect(
      [...settings.matchAll(/<span class="font-bold">([^<]+)<\/span>/gu)].map((m) => m[1]),
    ).toEqual([
      "使う機能",
      "会社情報",
      ...(feature === "expenses" ? ["経費の種類", "従業員"] : []),
      "利用者",
      "送信メール",
      "チャットへの通知",
      "外部連携",
      "監査ログ",
      "書き出しとバックアップ",
    ]);
    const rows = await loadFeatureRows({} as PrismaClient);
    expect(rows.map((row) => row.key)).toEqual([...keys, "chatNotifications", "externalApi"]);
    const setup = renderToStaticMarkup(
      <SetupProgressBar
        current="company"
        progress={{
          ready: false,
          booksOff: true,
          current: "company",
          done: {
            company: false,
            fiscal_year: false,
            accounts: false,
            wallets: false,
            opening: true,
          },
          skipped: { wallets: false, opening: false },
        }}
      />,
    );
    expect(
      [...setup.matchAll(/<span class="mt-1.5 hidden [^"]+">([^<]+)<\/span>/gu)].map((m) => m[1]),
    ).toEqual(["1 会社情報", "2 消費税", "3 口座", "完了"]);
    const actions = renderToStaticMarkup(
      await Actions({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
    );
    const filters = actions.match(/<nav aria-label="絞り込み"[^>]*>(.*?)<\/nav>/u)?.[1] ?? "";
    expect(labels(filters)).toEqual([
      "すべて",
      "記録",
      ...(feature === "invoicing" ? ["請求・入金"] : []),
      ...(feature === "expenses" ? ["支払"] : []),
      "期限",
    ]);
    expect(actions).toContain(item.title);
    if (item.href) expect(actions).toContain(item.href);
    else expect(actions).toMatch(/<button[^>]*>完了にする<\/button>/u);
    expect([shell, more, settings, setup, actions].join("")).not.toMatch(
      /試算表|決算|明細の取込|明細を取り込む|固定資産|申告/u,
    );
  });
}
