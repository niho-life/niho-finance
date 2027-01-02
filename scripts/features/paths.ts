import ts from "typescript";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./entries.ts";
import type { prepare } from "./build.ts";
import {
  canonicalNavigationRewrite,
  resolveNavigation,
} from "../../apps/web/lib/navigation-routes.ts";
import { navigation, notifications } from "../../apps/web/features/destinations.ts";

type Plan = Pick<ReturnType<typeof prepare>, "files" | "rewritten" | "template" | "name">;

// A route group is invisible, including when it contains the home page.
function route(file: string) {
  const match = /^apps\/web\/app\/(.*?)(?:\/)?(?:page\.tsx|route\.ts)$/.exec(file);
  if (!match) return null;
  return (
    "/" +
    match[1]!
      .split("/")
      .filter((part) => part && !part.startsWith("("))
      .join("/")
  );
}

function matches(pattern: string, path: string) {
  const parts = pattern.split("/");
  const segments = path.split("/");
  for (let i = 0; i < segments.length; i++) {
    if (parts[i]?.startsWith("[...")) return segments[i] !== "";
    if (parts[i] === undefined) return false;
    if (segments[i] !== parts[i] && !(parts[i]!.startsWith("[") && segments[i])) return false;
  }
  return parts.length === segments.length;
}

const fields = new Set(["href", "src", "action", "formAction", "start_url"]);
const calls = new Set([
  "fetch",
  "redirect",
  "revalidatePath",
  "router.push",
  "router.replace",
  "window.open",
  "postJson",
]);

function destination(node: ts.Node) {
  if (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) {
    const name = ts.isStringLiteralLike(node.name) ? node.name.text : node.name.getText();
    if (fields.has(name)) return node.initializer;
  }
  if (ts.isCallExpression(node)) {
    if (calls.has(node.expression.getText())) return node.arguments[0];
  }
  return undefined;
}

function literal(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return node.head.text + node.templateSpans.map((span) => "[id]" + span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const prefix = literal(node.left);
    if (prefix) return prefix + (literal(node.right) ?? "[id]");
  }
  return undefined;
}

// These are links controlled by a declaration or an existing books-only view.
// Keep exceptions specific to both source and target. A new use in another file is checked.
const optional = [
  [
    "packages/db/src/features/delivery-actions.ts",
    "/sales/send",
    "請求書・見積書が使える会社で、確認待ちの予約を開く",
  ],
  [
    "app/customers/profit/create-document.tsx",
    "/invoices/new /invoices/recurring/new",
    "請求書か発注書を使う場合だけ表示",
  ],
  ["app/(app)/invoices/[id]/page.tsx", "/customers/orders/[id]", "受注を見られる場合だけ表示"],
  ["app/(app)/invoices/new/page.tsx", "/customers/orders/[id]", "受注からの作成時だけ戻る"],
  ["app/customers/orders/[id]/actions.tsx", "/invoices/new", "請求が入のときだけ作成"],
  ["app/customers/orders/[id]/page.tsx", "/invoices/[id]", "請求が入のときだけ書類を表示"],
  [
    "app/customers/profit/create-document.tsx",
    "/invoices/[id]/edit",
    "請求が入のときの成果報酬の下書き",
  ],
  [
    "app/customers/profit/fee.tsx",
    "/invoices/[id] /invoices/[id]/edit",
    "請求が入のときの成果報酬の請求書",
  ],
  ["app/customers/profit/panel.tsx", "/invoices/[id]", "請求書の画面に差し込む案件欄"],
  ["app/(app)/actions/page.tsx", "/books /expenses/waiting /actions/statements", "帳簿の要対応"],
  ["app/(app)/_home/next-deadlines.ts", "/calendar", "帳簿の期限"],
  [
    "app/(app)/settings/export/accounting.tsx",
    "/books /settings/export/package /closing/statements /closing/statements/consumption-tax",
    "帳簿の書き出し",
  ],
  ["app/(app)/settings/page.tsx", "/employees", "経費の従業員設定"],
  ["app/(app)/settings/partners/[id]/page.tsx", "/entries", "帳簿の取引先別仕訳"],
  ["app/(app)/employees/page.tsx", "/payroll/employees", "給与が入のときの転送"],
  ["app/(app)/employees/actions.ts", "/attendance /leave", "勤怠がある版の再検証"],
  ["app/(app)/attendance/page.tsx", "/payroll/employees", "給与が入のときの従業員登録"],
  ["app/(app)/payroll/runs/new/run-form.tsx", "/attendance", "勤怠が入のときの締め"],
  ["app/(app)/payroll/settings/prior-pay/page.tsx", "/settings/handover", "帳簿の引き継ぎ"],
  ["app/(app)/payroll/employees/onboarding/page.tsx", "/calendar", "帳簿の期限"],
  ["app/(app)/payables/transfers/page.tsx", "/expenses", "経費の振込一覧"],
  ["app/(app)/expenses/page.tsx", "/sales", "請求だけの版の戻り先"],
  ["app/(app)/expenses/payments.tsx", "/entries/[id] /record /reports/aging", "帳簿の取引と残高"],
  [
    "app/(app)/expenses/_components/expense-claim-form.tsx",
    "/entries/[id] /settings/wallets",
    "帳簿の仕訳と口座",
  ],
  ["app/(app)/documents/_components/uploader.tsx", "/documents/[id]", "帳簿の証憑詳細"],
  ["app/(app)/invoices/actions.ts", "/entries/[id]", "帳簿の取引からの領収書発行"],
  [
    "app/(app)/sales/page.tsx",
    "/receivables/manual/[id] /reports/aging /record",
    "帳簿の入金と残高",
  ],
  ["app/(app)/sales/receipts/new/page.tsx", "/entries/[id]", "帳簿の取引からの領収書発行"],
  ["app/forbidden/page.tsx", "/books", "帳簿の閲覧者"],
  ["app/me/page.tsx", "/me/onboarding", "給与の入社手続き"],
  ["app/me/onboarding/page.tsx", "/me/expenses", "経費が入のときの申請"],
  [
    "packages/db/src/contracts.ts",
    "/payables/contracts/[id]",
    "支払予定・振込が入のときの業務委託の契約",
  ],
  ["app/me/requests/[id]/page.tsx", "/me/expenses", "経費の申請が入のときの本人の一覧"],
  ["app/me/expenses/page.tsx", "/me/issue-requests", "請求の発行申請"],
  ["components/settings/company-form.tsx", "/settings/fiscal-years", "帳簿の会計期間"],
  ["components/app-shell/deposited-evidence.tsx", "/documents/[id]", "帳簿の登録済み証憑"],
  ["lib/expense-claim-action.ts", "/record", "帳簿の役員立替"],
  ["packages/db/src/trade-origin.ts", "/entries/[id]", "帳簿の取引情報"],
  ["app/(app)/payables/[id]/page.tsx", "/documents/[id]", "帳簿の証憑詳細"],
  ["app/(app)/payables/_components/payable-form.tsx", "/payables", "帳簿の支払一覧"],
  [
    "app/(app)/invoices/[id]/page.tsx",
    "/documents/[id] /expenses/payables/manual/[id] /payables/[id]",
    "帳簿の証憑、手入力の支払、経費が入の支払",
  ],
  ["app/(app)/invoices/_components/receipt-section.tsx", "/documents/[id]", "帳簿の領収書控え"],
  [
    "packages/db/src/service-contracts.ts",
    "/payables/contracts/[id]",
    "経費単独の要対応は末尾に /notice を付ける",
  ],
  [
    "packages/db/src/trade-origin.ts",
    "/receivables/manual/[id] /payables/manual/[id]",
    "帳簿の手入力取引",
  ],
  ["features/books-nav.ts", "/books /closing /closing/assets", "帳簿の宣言だけが登録するナビ"],
  [
    "next.config.ts",
    "/api/documents/** /api/jobs/read-document /api/jobs/evidence-mail",
    "配布ファイルの追跡設定",
  ],
  ["proxy.ts", "/api/own/", "会社専用 API の拒否判定"],
  ["lib/authz.ts", "/api/ /api/own/", "権限判定の接頭辞"],
  [
    "lib/books-paths.ts",
    "/api/bank /api/imports /api/statements /api/entries",
    "帳簿専用 API の拒否判定",
  ],
  ["lib/own/handler.ts", "/api/own", "会社専用 API の接頭辞を取り除く"],
  ["lib/jobs/enqueue.ts", "/api/jobs/", "定期処理の接頭辞を確認"],
  ["setup.mjs", "/api/v1/openapi.json", "Access の外部確認"],
  ["packages/api/src/http.ts", "/api/v1", "別の API サーバの共通接頭辞"],
  ["packages/api/src/openapi.ts", "/api/v1", "別の API サーバの仕様書"],
] as const;
const exceptions = new Map(
  optional.flatMap(([file, paths, reason]) =>
    paths.split(" ").map((path) => [`${file} ${path}`, reason] as const),
  ),
);
export function unusedExceptions(used: Set<string>) {
  return [...exceptions.keys()].filter((key) => !used.has(key));
}

export function checkPaths(plan: Plan, used = new Set<string>()) {
  const files = [...plan.files, ...plan.template.keys()];
  const routes = files.flatMap((file) => route(file) ?? []);
  const errors = new Set<string>();
  const read = (file: string) =>
    plan.rewritten.get(file) ?? plan.template.get(file) ?? readFileSync(join(root, file), "utf8");
  function check(file: string, line: number, value: string) {
    if (!value.startsWith("/") || value.startsWith("//")) return;
    const url = new URL(value, "https://example.test");
    const path = url.pathname;
    if (files.includes("apps/web/public" + path)) return;
    const { legacyTarget, internalTarget } = resolveNavigation(url, "GET");
    const target = legacyTarget
      ? (canonicalNavigationRewrite(legacyTarget) ?? legacyTarget)
      : (internalTarget ?? url);
    if (routes.some((pattern) => matches(pattern, target.pathname))) return;
    const key = file.replace(/^apps\/web\//, "") + " " + path;
    if (exceptions.has(key)) {
      used.add(key);
      return;
    }
    errors.add(`${file}:${line} ${value}`);
  }
  const selected = ["common", ...plan.name.split("-")];
  const declarations = "apps/web/features/destinations.ts";
  if (files.includes(declarations)) {
    const tables: Record<string, Record<string, string>>[] = [navigation, notifications];
    for (const table of tables) {
      for (const [name, paths] of Object.entries(table)) {
        if (selected.includes(name))
          for (const path of Object.values(paths)) check(declarations, 1, path);
      }
    }
  }
  for (const file of files) {
    if (file === "ops/job-schedules.tsv") {
      const rows = read(file).trim().split("\n");
      for (const [index, row] of rows.entries()) {
        if (index) check(file, index + 1, "/api/jobs/" + row.split("\t")[0]);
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
    function visit(node: ts.Node, argument = false) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node))
        return;
      // BooksLink shows plain text when the application has no books.
      if (ts.isJsxAttributes(node) && node.parent.tagName.getText() === "BooksLink") return;
      const value = literal(node);
      if (value && (argument || value.startsWith("/api/"))) check(file, line(node), value);
      const target = destination(node);
      ts.forEachChild(node, (child) => {
        const branch = ts.isConditionalExpression(node) && child !== node.condition;
        const choice =
          ts.isBinaryExpression(node) &&
          [
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
            ts.SyntaxKind.AmpersandAmpersandToken,
          ].includes(node.operatorToken.kind);
        const wrapper =
          ts.isJsxExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node);
        const prefix =
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
          child === node.left;
        if (prefix && value?.startsWith("/api/")) return;
        visit(child, child === target || (argument && (branch || choice || wrapper)));
      });
    }
    visit(source);
  }
  return [...errors];
}
