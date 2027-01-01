import ts from "typescript";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./entries.ts";
import type { prepare } from "./build.ts";

type Plan = Pick<ReturnType<typeof prepare>, "files" | "rewritten" | "template" | "name">;

// A prefix must reach a segment boundary. A variable can stand for an id, never for a route name.
function route(file: string) {
  const match = /^apps\/web\/app\/(.*?)(?:\/)?(?:page\.tsx|route\.ts)$/.exec(file);
  if (!match) return null;
  return ("/" + match[1]!.replace(/\([^/]+\)\//g, "")).replace(/\/$/, "") || "/";
}

function matches(pattern: string, path: string, partial: boolean) {
  const parts = pattern.split("/");
  const segments = path.split("/");
  for (let i = 0; i < segments.length; i++) {
    if (parts[i]?.startsWith("[...")) return true;
    if (parts[i] === undefined) return false;
    if (segments[i] !== parts[i] && !parts[i]!.startsWith("[")) return false;
  }
  return partial ? parts.length > segments.length : parts.length === segments.length;
}

function destination(node: ts.Node) {
  if (ts.isJsxAttribute(node) && /^(href|src|action|formAction)$/.test(node.name.getText()))
    return node.initializer && ts.isJsxExpression(node.initializer)
      ? node.initializer.expression
      : node.initializer;
  if (
    ts.isPropertyAssignment(node) &&
    /^(href|src|action|formAction|start_url)$/.test(node.name.getText())
  )
    return node.initializer;
  if (ts.isCallExpression(node)) {
    const name = node.expression.getText();
    if (/^(fetch|redirect|revalidatePath|router\.(push|replace)|window\.open|postJson)$/.test(name))
      return node.arguments[0];
  }
  return undefined;
}

// These are links controlled by a declaration or an existing books-only view.
// Keep exceptions specific to both source and target. A new use in another file is checked.
const optional = [
  ["app/(app)/actions/page.tsx", "/books /expenses/waiting /actions/statements", "帳簿の要対応"],
  ["app/(app)/_home/next-deadlines.ts", "/calendar", "帳簿の期限"],
  ["app/(app)/settings/export/accounting.tsx", "/books /settings/export/package /closing/statements /closing/statements/consumption-tax", "帳簿の書き出し"],
  ["app/(app)/settings/feature-settings.ts", "/settings/requests /settings/expense-items", "経費の設定項目"],
  ["app/(app)/settings/page.tsx", "/employees", "経費の従業員設定"],
  ["app/(app)/settings/partners/[id]/page.tsx", "/entries", "帳簿の仕訳"],
  ["app/(app)/employees/page.tsx", "/payroll/employees", "給与が入のときの転送"],
  ["app/(app)/employees/actions.ts", "/attendance /leave", "勤怠がある版の再検証"],
  ["app/(app)/attendance/page.tsx", "/payroll/employees", "給与が入のときの従業員登録"],
  ["app/(app)/payroll/runs/new/run-form.tsx", "/attendance", "勤怠が入のときの締め"],
  ["app/(app)/payroll/settings/prior-pay/page.tsx", "/settings/handover", "帳簿の引き継ぎ"],
  ["app/(app)/payroll/employees/onboarding/page.tsx", "/calendar", "帳簿の期限"],
  ["app/(app)/payables/transfers/page.tsx", "/expenses", "経費の振込一覧"],
  ["app/(app)/expenses/page.tsx", "/sales", "請求だけの版の戻り先"],
  ["app/(app)/expenses/payments.tsx", "/entries/ /record /reports/aging", "帳簿の取引と残高"],
  ["app/(app)/expenses/_components/expense-claim-form.tsx", "/entries/ /settings/wallets", "帳簿の仕訳と口座"],
  ["app/(app)/expenses/_components/expense-queue-nav.tsx", "/payables/contracts", "帳簿の契約件数があるとき"],
  ["app/(app)/documents/_components/uploader.tsx", "/documents/", "帳簿の証憑詳細"],
  ["app/(app)/payables/new/page.tsx", "/documents", "帳簿の証憑一覧"],
  ["app/(app)/payables/[id]/page.tsx", "/documents/", "帳簿の証憑詳細"],
  ["app/(app)/payables/_components/payable-form.tsx", "/payables", "帳簿の支払一覧"],
  ["app/(app)/invoices/[id]/page.tsx", "/documents/ /expenses/payables/manual/ /payables/", "帳簿の証憑・支払、経費の支払"],
  ["app/(app)/invoices/_components/receipt-section.tsx", "/documents/", "帳簿の証憑詳細"],
  ["app/(app)/invoices/actions.ts", "/entries/", "帳簿の取引からの領収書発行"],
  ["app/(app)/sales/page.tsx", "/receivables/manual/ /reports/aging /record", "帳簿の入金と残高"],
  ["app/(app)/sales/sales-rows.tsx", "/receivables/manual/", "帳簿の手入力の入金"],
  ["app/(app)/sales/receipts/new/page.tsx", "/entries/", "帳簿の取引からの領収書発行"],
  ["app/forbidden/page.tsx", "/books", "帳簿の閲覧者"],
  ["app/me/page.tsx", "/me/onboarding", "給与の入社手続き"],
  ["app/me/onboarding/page.tsx", "/me/expenses", "経費が入のときの申請"],
  ["app/me/expenses/page.tsx", "/me/issue-requests", "請求の発行申請"],
  ["components/attendance/workforce-header.tsx", "/attendance /leave", "勤怠のタブ"],
  ["components/settings/company-form.tsx", "/settings/fiscal-years", "帳簿の会計期間"],
  ["components/app-shell/deposited-evidence.tsx", "/documents/", "帳簿の登録済み証憑"],
  ["features/workforce-nav.ts", "/attendance /leave /payroll", "共通ナビの機能別入口"],
  ["lib/expense-claim-action.ts", "/record", "帳簿の役員立替"],
  ["lib/record-queue.ts", "/record", "帳簿の連続記録"],
  ["lib/sales-query.ts", "/expenses /sales", "旧 URL の変換"],
  ["packages/db/src/chat.ts", "/sales", "請求の入金通知"],
  ["packages/db/src/features/deadline-actions.ts", "/closing", "帳簿の申告"],
  ["packages/db/src/trade-origin.ts", "/entries/", "帳簿の取引情報"],
] as const;
const exceptions = new Map(optional.flatMap(([file, paths, reason]) =>
  paths.split(" ").map(path => [`${file} ${path}`, reason] as const)
));
export function unusedExceptions(used: Set<string>) {
  return [...exceptions.keys()].filter(key => !used.has(key));
}

export function checkPaths(plan: Plan, used = new Set<string>()) {
  const files = [...plan.files, ...plan.template.keys()];
  const routes = files.flatMap((file) => route(file) ?? []);
  const errors = new Set<string>();
  const read = (file: string) =>
    plan.rewritten.get(file) ?? plan.template.get(file) ?? readFileSync(join(root, file), "utf8");
  function check(file: string, line: number, value: string, partial: boolean) {
    const path = value.split(/[?#]/)[0]!;
    if (!path.startsWith("/") || path.startsWith("//")) return;
    if (files.includes("apps/web/public" + path)) return;
    if (path === "/" && routes.includes("/")) return;
    if (path === "/own" && routes.includes("/own/[...path]")) return;
    if (path === "/api/own" && routes.includes("/api/own/[...path]")) return;
    const key = file.replace(/^apps\/web\//, "") + " " + path;
    if (exceptions.has(key)) {
      used.add(key);
      return;
    }
    if (path === "/api/v1" && files.includes("apps/api/src/main.ts")) return;
    if ((path === "/api/own" || path === "/own") && partial && routes.includes(path + "/[...path]")) return;
    if (path === "/me/attendance/corrections" && routes.includes(path + "/[id]")) return;
    if (path === "/me/preapprovals" && routes.includes(path + "/[id]")) return;
    if (path === "/me/payment-requests" && routes.includes(path + "/[id]")) return;
    const base = path
      .replace(/^\/sales\/invoices\//, "/invoices/")
      .replace(/^\/expenses\/payables\//, "/payables/")
      .replace(/^\/expenses\/claims\/new$/, "/expenses/new");
    if (base === "/invoices" && routes.includes("/sales")) return;
    if (base === "/payables" && routes.includes("/expenses")) return;
    if (base === "/expenses/claims/new" && routes.includes("/expenses/new")) return;
    if (routes.some((pattern) => matches(pattern, partial && base.endsWith("/") ? base.slice(0, -1) : base, partial)))
      return;
    errors.add(`${file}:${line} ${value}`);
  }
  for (const file of files) {
    if (file === "ops/job-schedules.tsv") {
      const rows = read(file).trim().split("\n");
      for (const [index, row] of rows.entries()) {
        if (index) check(file, index + 1, "/api/jobs/" + row.split("\t")[0], false);
      }
      continue;
    }
    if (!/\.(tsx?|m?js|webmanifest)$/.test(file) || /(?:\/test\/|\.test\.|\.d\.ts$)/.test(file))
      continue;
    const source = ts.createSourceFile(
      file,
      read(file),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".webmanifest") ? ts.ScriptKind.JSON : undefined,
    );
    const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node))
        return;
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
        const value = node.text;
        const parent = ts.isTemplateHead(node) ? node.parent : node;
        const concat =
          ts.isBinaryExpression(parent.parent) &&
          parent.parent.operatorToken.kind === ts.SyntaxKind.PlusToken;
        const dynamic = ts.isTemplateHead(node) || concat;
        const partial = dynamic && value.endsWith("/");
        const use = parent.parent;
        const api = value.startsWith("/api/");
        if (value.startsWith("/") && (api || !file.startsWith("packages/api/"))) {
          if (
            ts.isCallExpression(use) &&
            /\.(startsWith|includes|endsWith|slice|replace|match)$/.test(use.expression.getText())
          )
            return;
          if (ts.isBinaryExpression(use) && !concat && !api) return;
          if (ts.isPropertyAssignment(use) && use.name === node) return;
          if (ts.isJsxAttribute(use) && !destination(use) && !api) return;
          if (ts.isArrayLiteralExpression(use) && ts.isPropertyAssignment(use.parent) &&
            ["match", "morePaths"].includes(use.parent.name.getText())) return;
          if (file.startsWith("apps/web/samples/") && !api) return;
          if (file.startsWith("apps/web/scripts/") && !api) return;
          if (file === "apps/web/proxy.ts" && !api && !destination(use)) return;

          if (file === "apps/web/components/app-shell/nav-items.ts" && ts.isArrayLiteralExpression(use)) return;
          if (file === "apps/web/features/invoicing-nav.ts" && ts.isArrayLiteralExpression(use)) return;



          if (file === "apps/web/lib/jobs/notify.ts" && !api && value.startsWith("/me/")) return;








          if (
            file === "apps/web/lib/books-paths.ts" ||
            file === "apps/web/lib/navigation-routes.ts"
          )
            return;
          if (file === "apps/web/next.config.ts") return;

          if (
            file === "apps/web/features/books-nav.ts" ||
            (file === "apps/web/lib/authz.ts" && !api)
          )
            return;




          if (file.startsWith("packages/") && !api && !file.startsWith("packages/db/src/")) return;
          if (
            file.startsWith("packages/db/src/") &&
            !api &&
            !/\b(href|path|url)\b/.test(use.getText()) &&
            !file.includes("/features/")
          )
            return;
          if (file.startsWith("apps/web/") || api || file.startsWith("packages/db/src/"))
            check(file, line(node), value, partial);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return [...errors];
}
