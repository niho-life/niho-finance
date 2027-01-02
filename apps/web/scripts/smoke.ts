import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { createSignInSession, getPrismaClient } from "@niho-finance/db";
import { booksPath } from "../lib/books-paths";
import {
  entranceUrls,
  featureEntrances,
  matchesEntrance,
  pageLinks,
  retainedLink,
} from "./feature-entrances";
import { actors, prepareSmokeFixtures, turnFeaturesOff } from "./smoke-fixtures";
import { checkBrowser } from "./smoke-browser";

const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
const database = new URL(process.env.DATABASE_URL ?? "");
const booksOff = database.pathname === "/niho_finance_ci_smoke_books_off";
if (
  !["127.0.0.1", "localhost"].includes(database.hostname) ||
  (!booksOff && database.pathname !== "/niho_finance_ci_smoke")
) {
  throw new Error("煙テスト専用のローカルDB niho_finance_ci_smoke を指定してください。");
}

type Role = keyof typeof actors;
type Fixtures = Awaited<ReturnType<typeof prepareSmokeFixtures>>;
const refusal = "この画面は開けません";

async function routePatterns(directory = "app", prefix = ""): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const routes = entries.some((entry) => entry.isFile() && /^page\.(?:tsx?|jsx?)$/.test(entry.name))
    ? [prefix || "/"]
    : [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || entry.name.startsWith("@")) continue;
    const segment = entry.name.startsWith("(") && entry.name.endsWith(")") ? "" : `/${entry.name}`;
    routes.push(...(await routePatterns(join(directory, entry.name), prefix + segment)));
  }
  return routes;
}

function dynamicRoutes(data: Fixtures, role: Role): Record<string, string> {
  const { delivery, issueRequest } = data.personal[role === "viewer" ? "employee" : role];
  const {
    asset,
    batch,
    bonus,
    contract,
    document,
    editInvoice,
    employee,
    entry,
    expense,
    integration,
    invoice,
    officer,
    order,
    partner,
    payable,
    preapproval,
    receipt,
    receivable,
    recurring,
    request,
    salary,
    wallet,
    year,
  } = data;
  return {
    "/me/hours": "/me/hours?date=2026-01-05&view=month",
    "/customers/hours": "/customers/hours?month=2026-01&by=person&unit=day",
    "/customers/hours/[userId]": `/customers/hours/${data.staff}`,
    "/customers/hours/deals/[dealId]": `/customers/hours/deals/${data.deal}`,
    "/customers/orders/[id]": `/customers/orders/${data.dealOrder}`,
    "/customers/orders/[id]/edit": `/customers/orders/${data.dealOrder}/edit`,
    "/customers/deals/[id]/orders/new": `/customers/deals/${data.deal}/orders/new`,
    "/customers/deals/[id]": `/customers/deals/${data.deal}`,
    "/customers/[id]": `/customers/${data.prospect}?task=${data.task}`,
    "/attendance/[employeeId]": `/attendance/${employee}`,
    "/leave/[employeeId]": `/leave/${employee}`,
    "/me/leave/[id]": `/me/leave/${data.leave}`,
    "/me/attendance/corrections/[id]": `/me/attendance/corrections/${data.correction}`,
    "/closing/assets/[id]": `/closing/assets/${asset}`,
    "/documents/[id]": `/documents/${document}`,
    "/documents/[id]/split": `/documents/${document}/split`,
    "/entries/[id]": `/entries/${entry}`,
    "/entries/[id]/correct": `/entries/${entry}/correct`,
    "/expenses/orders/[id]/payable": `/expenses/orders/${order}/payable`,
    "/imports/[batchId]": `/imports/${batch}`,
    "/imports/wallets/[walletId]": `/imports/wallets/${wallet}`,
    "/invoices/[id]": `/invoices/${invoice}`,
    "/invoices/[id]/edit": `/invoices/${editInvoice}/edit`,
    "/invoices/recurring/[id]": `/invoices/recurring/${recurring}`,
    "/invoices/recurring/[id]/edit": `/invoices/recurring/${recurring}/edit`,
    "/payables/[id]": `/payables/${document}`,
    "/payables/contracts/[id]": `/payables/contracts/${contract}`,
    "/payables/contracts/[id]/notice": `/payables/contracts/${contract}/notice`,
    "/payables/manual/[id]": `/payables/manual/${payable}`,
    "/payroll/bonus/[id]": `/payroll/bonus/${bonus}`,
    "/payroll/bonus/[id]/payslips/[employeeId]": `/payroll/bonus/${bonus}/payslips/${employee}`,
    "/payroll/employees/[id]": `/payroll/employees/${employee}`,
    "/payroll/employees/[id]/leave": `/payroll/employees/${employee}/leave`,
    "/payroll/employees/[id]/officer": `/payroll/employees/${officer}/officer`,
    "/payroll/employees/[id]/retirement": `/payroll/employees/${officer}/retirement`,
    "/payroll/employees/[id]/terms": `/payroll/employees/${employee}/terms`,
    "/payroll/runs/[id]": `/payroll/runs/${salary}`,
    "/payroll/runs/[id]/payslips/[employeeId]": `/payroll/runs/${salary}/payslips/${employee}`,
    "/payroll/statements/[year]/[employeeId]": `/payroll/statements/${year}/${employee}`,
    "/payroll/statements/[year]/csv": `/payroll/statements/${year}/csv`,
    "/payroll/statements/[year]/fees/csv": `/payroll/statements/${year}/fees/csv`,
    "/payroll/year-end/[year]/[employeeId]": `/payroll/year-end/${year}/${employee}`,
    "/payroll/year-end/[year]/[employeeId]/ledger": `/payroll/year-end/${year}/${employee}/ledger`,
    "/receivables/manual/[id]": `/receivables/manual/${receivable}`,
    "/sales/receipts/[id]": `/sales/receipts/${receipt}`,
    "/settings/integrations/[id]": `/settings/integrations/${integration}`,
    "/settings/partners/[id]": `/settings/partners/${partner}`,
    "/settings/wallets/[walletId]/bank": `/settings/wallets/${wallet}/bank`,
    "/me/expenses/[id]": `/me/expenses/${expense}`,
    "/me/issue-requests/[id]": `/me/issue-requests/${issueRequest}`,
    "/me/payment-requests/[id]": `/me/payment-requests/${request}`,
    "/contracts/[id]": "/contracts/" + data.agreement,
    "/me/requests/[id]": "/me/requests/" + data.workflow,
    "/me/requests/new": "/me/requests/new?form=" + data.form,
    "/settings/request-forms/[id]": "/settings/request-forms/" + data.form,
    "/me/preapprovals/[id]": `/me/preapprovals/${preapproval}`,
    "/me/payslips/[id]": `/me/payslips/${delivery}`,
    "/own/[...path]": "/own/visits",
  };
}

function viewerMayRead(pattern: string) {
  return (
    pattern.startsWith("/reports") ||
    pattern.startsWith("/settings/export") ||
    [
      "/",
      "/forbidden",
      "/actions",
      "/closing/assets",
      "/documents",
      "/statements",
      "/books?tab=reports",
      "/closing?tab=year-end",
      "/entries/[id]",
      "/documents/[id]",
    ].includes(pattern)
  );
}

function shouldRefuse(role: Role, pattern: string) {
  if (pattern.startsWith("/contracts") && role === "employee") return pattern === "/contracts/new";
  if (pattern.startsWith("/settings/request-forms")) return role !== "owner";
  if (pattern.startsWith("/customers/hours")) return role === "viewer" || role === "employee";
  if (
    pattern.startsWith("/customers/orders") ||
    pattern.endsWith("/orders/new") ||
    pattern === "/customers/profit" ||
    pattern === "/customers/profit/unassigned" ||
    pattern === "/customers/deals/[id]"
  )
    return role === "employee" || role === "viewer";
  if (pattern.startsWith("/customers"))
    return role === "viewer" || (role !== "owner" && pattern === "/customers/stages");
  if (role === "viewer") return !viewerMayRead(pattern);
  // The fixture's 経理 is new, so 給与を扱う is off: the owner opens the payroll screens.
  if (role === "accountant")
    return (
      pattern === "/settings/audit-log" ||
      pattern === "/settings/chat" ||
      pattern.startsWith("/settings/integrations") ||
      pattern === "/settings/own" ||
      pattern === "/payables/transfers" ||
      // 給与が入の会社では、給与の従業員へ移る。
      pattern === "/employees" ||
      pattern === "/payroll" ||
      pattern.startsWith("/payroll/")
    );
  return (
    role === "employee" &&
    pattern !== "/" &&
    pattern !== "/forbidden" &&
    pattern !== "/me" &&
    !pattern.startsWith("/me/")
  );
}

function checkScripts(html: string, policy: string | null) {
  const nonce = policy?.match(/(?:^|;\s*)script-src [^;]*'nonce-([^']+)'/u)?.[1];
  if (!nonce) throw new Error("画面の CSP に nonce がありません");
  for (const tag of html.matchAll(/<script\b([^>]*)>[\s\S]*?<\/script>/giu)) {
    if (tag[1]?.match(/\snonce="([^"]+)"/u)?.[1] !== nonce)
      throw new Error("script の nonce が応答の CSP と一致しません");
  }
}

async function checkStaticPages() {
  const root = ".next/server";
  for (const file of await readdir(root, { recursive: true })) {
    if (!/^(?:app|pages)\/.*\.html$/u.test(file)) continue;
    const html = await readFile(join(root, file), "utf8");
    if (/<script\b/iu.test(html)) throw new Error(`${file} に要求ごとの nonce を付けられません`);
    if (file.endsWith("500.html") || file.endsWith("_global-error.html")) {
      if (!html.includes("画面を表示できませんでした") || !html.includes('href="/"'))
        throw new Error(`${file} に障害時の案内がありません`);
    }
  }
}

async function request(origin: URL, route: string, cookie?: string) {
  let target = new URL(route, origin);
  for (let redirects = 0; redirects < 6; redirects++) {
    const response = await fetch(target, {
      headers: cookie ? { cookie } : {},
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const location = response.headers.get("location");
    if (location && response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      target = new URL(location, target);
      if (target.origin !== origin.origin)
        throw new Error("ローカルの外にリダイレクトされました。");
    } else {
      const html = await response.text();
      if (response.headers.get("content-type")?.startsWith("text/html"))
        checkScripts(html, response.headers.get("content-security-policy"));
      return { status: response.status, html, path: target.pathname };
    }
  }
  throw new Error("リダイレクトが6回続きました。");
}

async function waitUntilReady(child: ChildProcess, origin: URL) {
  for (let i = 0; i < 80 && child.exitCode === null; i++) {
    try {
      const response = await fetch(new URL("/api/health", origin), {
        signal: AbortSignal.timeout(2000),
      });
      await response.body?.cancel();
      return;
    } catch {
      await setTimeout(250);
    }
  }
  throw new Error("Next.js が応答しませんでした。");
}

async function checkExpiredSession() {
  const origin = new URL("http://localhost:3319");
  const db = getPrismaClient();
  const session = await createSignInSession(
    db,
    { method: "oidc", email: actors.owner },
    new Date(Date.now() - 8 * 86400_000),
  );
  if (!session) throw new Error("期限切れのログインを準備できません");
  const child = spawn(
    process.execPath,
    [next, "start", "--hostname", origin.hostname, "--port", origin.port],
    {
      env: {
        ...process.env,
        NIHO_FINANCE_ENV: "local",
        NIHO_FINANCE_APP_URL: origin.origin,
        NIHO_FINANCE_OIDC_ISSUER: "https://issuer.example.test",
        NIHO_FINANCE_OIDC_CLIENT_ID: "test",
        NIHO_FINANCE_OIDC_CLIENT_SECRET: "test",
      },
      stdio: "ignore",
    },
  );
  const stopped = once(child, "close");
  try {
    await waitUntilReady(child, origin);
    const result = await request(origin, "/settings", "niho_session=" + session.token);
    if (result.path !== "/sign-in" || result.status !== 200)
      throw new Error("期限切れのログインから戻れません");
  } finally {
    child.kill();
    await stopped;
    await db.$disconnect();
  }
}

async function verifyRole(
  role: Role,
  port: number,
  routes: readonly [string, string][],
  storage: string,
  erasedPath: string,
  featuresOff = false,
) {
  const origin = new URL(`http://127.0.0.1:${port}`);
  const child = spawn(
    process.execPath,
    [next, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      env: {
        ...process.env,
        NIHO_FINANCE_ENV: "local",
        NIHO_FINANCE_IAP_AUDIENCE: "",
        NIHO_FINANCE_ACTOR: actors[role],
        NIHO_FINANCE_STORAGE_DIR: storage,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const stopped = once(child, "close");
  let log = "";
  function capture(chunk: Buffer) {
    log = (log + chunk.toString()).slice(-20_000);
  }
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const failures: string[] = [];
  const seen = new Set<string>();
  const entrances = Object.entries(featureEntrances).flatMap(([key, row]) =>
    [...entranceUrls(row)].map((href) => ({ key, href, row })),
  );

  function checkLinks(path: string, html: string) {
    for (const link of pageLinks(html)) {
      if (booksOff && booksPath(new URL(link, "https://example.invalid")))
        throw new Error(`${path}: 帳簿がオフでも ${link} が表示されました`);
      for (const { key, href, row } of entrances) {
        if (!matchesEntrance(link, href)) continue;
        if (key === "books" && !booksOff && featuresOff) continue;
        if (featuresOff && retainedLink(row, href, path)) continue;
        if (featuresOff) throw new Error(`${path}: ${key} がオフでも ${link} が表示されました`);
        seen.add(href);
      }
    }
  }

  async function checkRoute([pattern, url]: [string, string]) {
    try {
      const { status, html, path } = await request(origin, url);
      const denied = status === 403 || html.includes(refusal);
      // A screen of a feature that is off may move, or not be found: it only must not fail.
      if (booksOff && role === "owner" && pattern === "/export" && status !== 200)
        throw new Error("書き出しを開けません");
      if ((featuresOff || pattern === "/export") && status === 404) return;
      // ログインの方式を選ばない環境では、ログインの画面を出さない。
      if (pattern === "/sign-in" && status === 404) return;
      // 会社専用の部分を置いていない配備では、その画面を出さない。
      if (["/own/[...path]", "/settings/own"].includes(pattern) && status === 404) return;
      if (status >= 500 || /__next_error__|NEXT_HTTP_ERROR_FALLBACK;500/.test(html)) {
        throw new Error(`描画エラー (HTTP ${status})`);
      }
      if (status === 200 && !denied) checkLinks(path, html);
      if (featuresOff) return;
      if (shouldRefuse(role, pattern)) {
        if (!denied) throw new Error(`権限で拒否されませんでした (HTTP ${status}, ${path})`);
        return;
      }
      if (status !== 200 || (denied && pattern !== "/forbidden"))
        throw new Error(`画面が開けません (HTTP ${status}, ${path})`);
      if (
        pattern.startsWith("/customers") &&
        !pattern.startsWith("/customers/hours") &&
        pattern !== "/customers/stages" &&
        pattern !== "/customers/import" &&
        !html.includes("架空商事")
      )
        throw new Error("顧客が表示されません");
      if (pattern === "/customers/profit" && path !== "/customers/deals")
        throw new Error("案件の一覧へ移動しませんでした");
      if (pattern === "/customers/deals" && role !== "employee" && !html.includes("粗利（実績）"))
        throw new Error("案件の粗利が表示されません");
      if (/^\/customers\/hours\/.*\[/.test(pattern) && !html.includes("架空の案件"))
        throw new Error("工数が表示されません");
      if (pattern === "/customers/[id]") {
        const { html: erased } = await request(origin, erasedPath);
        if (!erased.includes("消去済みの顧客") || erased.includes("対応を記録"))
          throw new Error("消去済みの顧客の表示が違います");
      }
      if (pattern === "/customers/merge" && !html.includes("顧客を統合する"))
        throw new Error("統合の操作がありません");
      if (pattern === "/customers/duplicates" && !html.includes("別の顧客として残す"))
        throw new Error("重複の候補がありません");
      if (pattern === "/customers/import" && !html.includes("Excel の表を貼り付け"))
        failures.push("顧客の取り込みの欄がありません");
      if (pattern === "/customers/deals/[id]" && !html.includes("架空の受注"))
        throw new Error("受注が表示されません");
      if (pattern === "/imports/csv" && path !== "/books" && path !== "/imports")
        throw new Error("明細の取込へ移動しませんでした。");
      if (
        role === "employee" &&
        pattern === "/" &&
        !path.startsWith("/me") &&
        path !== "/customers"
      )
        throw new Error("ホームから本人画面へ移動しませんでした。");
    } catch (error) {
      failures.push(
        `${role} ${pattern}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  try {
    await waitUntilReady(child, origin);
    if (role === "owner" && !featuresOff) {
      const deal = routes.find(([pattern]) => pattern === "/customers/deals/[id]")?.[1];
      if (deal)
        for (const url of [
          "/customers/export?kind=customers",
          "/customers/export?kind=records",
          "/customers/export?kind=deals",
          "/customers/profit/export",
          deal + "/export",
          "/customers/hours/export?month=2026-01&unit=month",
          "/contracts/export",
          "/me/requests/export?form=" +
            routes
              .find(([pattern]) => pattern === "/settings/request-forms/[id]")?.[1]
              .split("/")
              .at(-1),
        ]) {
          const response = await fetch(new URL(url, origin));
          if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv"))
            failures.push(url + " のCSVを書き出せません");
          await response.body?.cancel();
        }
    }
    for (let i = 0; i < routes.length; i += 4) {
      await Promise.all(routes.slice(i, i + 4).map(checkRoute));
    }
    if (role === "owner" && !featuresOff) {
      const missing = await request(origin, "/smoke-missing-page");
      if (missing.status !== 404) throw new Error("404 の画面を確認できません");
      await checkBrowser(origin, routes);
    }
  } finally {
    child.kill();
    await stopped;
  }
  if (!featuresOff) {
    for (const { href, row } of entrances) {
      if (
        row === featureEntrances.contracts &&
        href === row.personal &&
        role === "owner" &&
        !seen.has(href)
      )
        failures.push("契約書の入口が見つかりません");
      if (row === featureEntrances.workflow && href === row.personal) continue;
      if (row.menus?.includes(href) || row === featureEntrances.books) continue;
      // 代理申請は管理者、本人の申請・勤怠・休暇は従業員で確認する。
      const expectedRole =
        row.personal === href || row.personalActions?.includes(href) ? "employee" : "owner";
      if (role === expectedRole && !seen.has(href)) {
        failures.push(`${role} の画面に入口が見つかりません: ${href}`);
      }
    }
  }
  const label = featuresOff ? `${role}（機能オフ）` : role;
  console.log(`${label}: ${routes.length} 画面、${failures.length} 件の失敗`);
  if (failures.length) console.error(failures.sort().join("\n") + "\n" + log);
  return failures.length;
}

async function smoke() {
  await checkStaticPages();
  const storage = await mkdtemp(join(tmpdir(), "niho-smoke-"));
  try {
    const patterns = [...new Set(await routePatterns())].sort();
    if (!patterns.includes("/") || !patterns.includes("/me"))
      throw new Error("画面の起点が見つかりませんでした。");
    const fixtures = await prepareSmokeFixtures(storage, booksOff);
    if (!booksOff) await checkExpiredSession();
    const queries: Record<string, string> = {
      "/customers/merge": `?a=${fixtures.prospect}&b=${fixtures.duplicate}`,
      "/customers": "?assigneeId=",
      "/invoices/new": `?deal=${fixtures.deal}`,
      "/invoices/apply": `?statement=${fixtures.deposit}`,
      "/payables/apply": `?statement=${fixtures.withdrawal}`,
      "/sales/receipts/new": `?entry=${fixtures.sale}`,
      "/me/issue-requests/new": "?type=quote",
    };
    const canonical = [
      "/books?tab=reports",
      "/closing?tab=year-end",
      "/expenses?queue=claims",
      "/sales?type=receipt",
    ];
    console.log(
      `静的 ${patterns.length - patterns.filter((route) => route.includes("[")).length}、動的 ${patterns.filter((route) => route.includes("[")).length}、表示タブ ${canonical.length}`,
    );
    const routesOf = (role: Role) => {
      const example = dynamicRoutes(fixtures, role);
      return [...patterns, ...canonical].map((route): [string, string] => {
        const path = route.includes("[") ? example[route] : route;
        if (!path) throw new Error(`動的ルートの架空データを追加してください: ${route}`);
        return [route, path + (queries[route] ?? "")];
      });
    };
    const results = booksOff
      ? []
      : await Promise.allSettled(
          (Object.keys(actors) as Role[]).map(async (role, index) =>
            verifyRole(
              role,
              3310 + index,
              routesOf(role),
              storage,
              "/customers/" + fixtures.erased,
            ),
          ),
        );
    await turnFeaturesOff(booksOff);
    results.push(
      ...(await Promise.allSettled(
        (["owner", "employee"] as const).map(async (role, index) =>
          verifyRole(
            role,
            3320 + index,
            routesOf(role),
            storage,
            "/customers/" + fixtures.erased,
            true,
          ),
        ),
      )),
    );
    for (const result of results) {
      if (result.status === "rejected") console.error(result.reason);
      if (result.status === "rejected" || result.value !== 0) process.exitCode = 1;
    }
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
}

smoke().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
