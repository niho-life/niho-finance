// Requires features: books invoicing expenses attendance payroll
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * Every Server Action and every route checks the role first (23-users-and-expenses §3.1, §3.2): the
 * first statements of each exported function are
 *   const denied = await authorizeAction("<role>"); if (denied) return denied;
 * (routes: `authorizeRoute(…)`). A lane that adds a Server Action or a route without it fails here.
 */

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appDir = path.join(webDir, "app");
const componentsDir = path.join(webDir, "components");

/** The 管理者-only operations of 23 §1 (締め・会社情報・会計期間・証憑の規程・銀行 API の接続・利用者・初期設定). */
const OWNER_ACTIONS: Readonly<Record<string, readonly string[] | "all">> = {
  "customers/hours/actions.ts": ["categoryAction"],
  "library/actions.ts": ["purgeAction"],
  "contracts/actions.ts": ["removeContractAction", "restoreContractAction"],
  "customers/actions.ts": [
    "deleteCustomerAction",
    "previewEraseAction",
    "eraseAction",
    "restoreCustomerAction",
    "deleteDealAction",
    "restoreDealAction",
    "stageSettingsAction",
  ],
  "(app)/settings/company/branding-actions.ts": "all",
  "(app)/settings/company/labor-insurance-action.ts": ["saveLaborInsuranceAction"],
  "(app)/settings/fiscal-years/carried-trades/actions.ts": "all",
  "(app)/settings/chat/actions.ts": "all",
  "(app)/settings/features/actions.ts": "all",
  "(app)/settings/ai/actions.ts": "all",
  "(app)/settings/integrations/actions.ts": "all",
  "(app)/settings/integrations/[id]/webhook-actions.ts": "all",
  "(app)/settings/request-forms/actions.ts": "all",
  "(app)/settings/requests/actions.ts": ["saveRequestSettingsAction"],
  "(app)/settings/actions.ts": [
    "saveCompanyAction",
    "saveExternalTax",
    "saveLocalTaxAction",
    "savePreBookTaxAction",
    "saveOpeningBalanceAction",
    "saveElectronicBooksNoticeAction",
    "updateFiscalYearAction",
    "saveFiscalYearInvoiceRegistrationAction",
    "previewFiscalYearPeriodAction",
    "updateFiscalYearPeriodAction",
    "createNextFiscalYearAction",
    "previewFiscalYearCloseAction",
    "closeFiscalYearAction",
  ],
  "(app)/closing/_filing/actions.ts": ["saveFilingShareholdersAction"],
  "(app)/closing/actions.ts": [
    "startYearEndAction",
    "cancelYearEndAction",
    "closeYearAction",
    "reopenYearAction",
  ],
  "(app)/settings/documents-policy/actions.ts": [
    "saveRecordsPolicyAction",
    "saveRetentionYearAction",
  ],
  // 銀行 API の接続・口座の選択・切断: the bank's authorization of the company's account.
  "(app)/settings/wallets/[walletId]/bank/actions.ts": [
    "connectBankAction",
    "chooseBankAccountAction",
    "disconnectBankAction",
  ],
  "(app)/settings/own/actions.ts": "all",
  "(app)/settings/users/actions.ts": "all",
  "setup/actions.ts": "all",
};

/** Server Actions 閲覧 may run (23 §3.1): the 受け渡しパッケージ request (14 §16.1, #55). */
const VIEWER_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  "(app)/settings/export/package/actions.ts": ["requestHandoverPackage"],
};

/** The argument of `authorizeRoute` per route (23 §3.2); `/api/health` and `/api/jobs/*` are not users'. */
const ROUTE_GUARDS: Readonly<Record<string, string>> = {
  "customers/export/route.ts": '"owner", { registerFirstOwner: false }',
  "customers/profit/export/route.ts": '"dealProfit", { registerFirstOwner: false }',
  "customers/deals/[id]/export/route.ts": '"dealProfit", { registerFirstOwner: false }',
  "customers/hours/export/route.ts": '"hours", { registerFirstOwner: false }',
  "(app)/payables/transfers/[id]/file/route.ts": '"accountant"',
  "me/expenses/settlements/[paymentId]/csv/route.ts": '"employee"',
  "me/expenses/settlements/[paymentId]/pdf/route.ts": '"employee"',
  "me/issue-requests/[id]/pdf/route.ts": '"employee"',
  "me/payment-requests/[id]/evidence/route.ts": '"employee"',
  "me/expenses/readings/route.ts": '"employee", { json: true }',
  "me/expenses/[id]/receipt/[documentId]/route.ts": '"employee"',
  "(app)/settings/partners/csv/route.ts": '"accountant"',
  "(app)/export/download/route.ts": '"accountant"',
  "(app)/closing/filing-export/route.ts": '"accountant"',
  "(app)/closing/statements/export/route.ts": '"accountant"',
  "(app)/closing/assets/export/route.ts": '"viewer", { registerFirstOwner: false }',
  "(app)/closing/assets/return/export/route.ts": '"accountant"',
  "(app)/invoices/[id]/pdf/route.ts": '"accountant"',
  "(app)/invoices/preview/pdf/route.ts": '"accountant", { json: true, registerFirstOwner: false }',
  "(app)/invoices/[id]/receipt/pdf/route.ts": '"accountant"',
  "(app)/payroll/annual/labor/[id]/export/route.ts": '"payroll"',
  "(app)/payroll/annual/labor-insurance/export/route.ts": '"payroll"',
  "(app)/payroll/annual/filings/csv/route.ts": '"payroll"',
  "(app)/payroll/bonus/[id]/payslips/[employeeId]/pdf/route.ts": '"payroll"',
  "(app)/payroll/employees/onboarding/attachments/[id]/[kind]/route.ts": '"payroll"',
  "(app)/payroll/employees/onboarding/filings/[employeeId]/[kind]/route.ts": '"payroll"',
  "(app)/sales/pdf/route.ts": '"accountant"',
  "(app)/sales/receipts/[id]/pdf/route.ts": '"accountant"',
  "(app)/payroll/runs/[id]/csv/route.ts": '"payroll"',
  "(app)/payroll/runs/[id]/payslips/[employeeId]/pdf/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/[employeeId]/report/pdf/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/[employeeId]/slip/pdf/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/csv/download/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/fees/csv/download/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/fees/pdf/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/summary/pdf/route.ts": '"payroll"',
  "(app)/payroll/statements/[year]/totals/pdf/route.ts": '"payroll"',
  "(app)/payroll/year-end/[year]/[employeeId]/files/[id]/route.ts": '"payroll"',
  "(app)/payroll/year-end/[year]/[employeeId]/ledger/pdf/route.ts": '"payroll"',
  "(app)/leave/export/route.ts": '"accountant", { registerFirstOwner: false }',
  "(app)/attendance/export/route.ts": '"accountant", { registerFirstOwner: false }',
  "(app)/entries/export/route.ts": '"accountant", { registerFirstOwner: false }',
  "(app)/reports/aging/confirmation/route.ts": '"viewer"',
  "(app)/reports/export/route.ts": '"viewer"',
  "(app)/settings/audit-log/export/route.ts": '"owner", { registerFirstOwner: false }',
  "(app)/settings/export/package/download/route.ts": '"viewer"',
  "(app)/settings/export/download/route.ts": "downloadMinimum(request)",
  "(app)/payroll/withholding/csv/route.ts": '"payroll"',
  "(app)/payroll/employees/[id]/retirement/pdf/route.ts": '"payroll"',
  "(app)/payroll/employees/[id]/terms/[version]/route.ts": '"payroll"',
  "me/payslips/terms/[id]/route.ts": '"employee", { allowPayrollOnly: true }',
  "me/requests/[id]/pdf/route.ts": '"employee"',
  "me/requests/attachments/[id]/route.ts": '"employee"',
  "library/files/prepare/route.ts": '"library", { json: true }',
  "library/files/upload/route.ts": '"library", { json: true }',
  "library/files/complete/route.ts": '"library", { json: true }',
  "library/download/route.ts": '"library", { json: true }',
  "library/[id]/download/route.ts": '"library", { json: true }',
  "library/[id]/file/route.ts": '"library", { json: true }',
  "library/[id]/confirmations/route.ts": '"library"',
  "library/[id]/content/route.ts": '"library", { json: true }',
  "library/[id]/end/route.ts": '"library", { json: true }',
  "library/[id]/image/[image]/route.ts": '"library", { json: true }',
  "contracts/export/route.ts": '"accountant", { registerFirstOwner: false }',
  "contracts/[id]/files/[documentId]/route.ts": '"employee", { registerFirstOwner: false }',
  "me/requests/export/route.ts": '"accountant", { registerFirstOwner: false }',
  "me/preapprovals/[id]/attachment/route.ts": '"employee"',
  "me/year-end/[year]/files/[id]/route.ts": '"employee"',
  "me/payslips/[id]/pdf/route.ts": '"employee", { allowPayrollOnly: true }',
  "api/bank/gmo-aozora/authorize/route.ts": '"owner"',
  "api/bank/gmo-aozora/callback/route.ts": '"owner"',
  "api/documents/[id]/thumbnail/route.ts": '"accountant", { registerFirstOwner: false }',
  "api/documents/[id]/timestamp/route.ts": '"accountant", { registerFirstOwner: false }',
  "api/documents/[id]/split-preview/route.ts": '"accountant", { registerFirstOwner: false }',
  "api/documents/archive/route.ts": '"accountant", { json: true }',
  "api/own/[...path]/route.ts": '"signedIn", { json: true, registerFirstOwner: false }',
  "api/comments/route.ts": '"viewer", { json: true }',
  "api/comments/resolve/route.ts": '"accountant", { json: true }',
  "api/documents/[id]/file/route.ts": '"viewer", { registerFirstOwner: false }',
  "api/documents/complete/route.ts": '"accountant", { json: true }',
  "api/documents/index.csv/route.ts": '"accountant"',
  "api/documents/prepare/route.ts": '"accountant", { json: true }',
  "api/documents/readings/route.ts": '"accountant", { json: true }',
  "api/documents/upload/route.ts": '"accountant", { json: true }',
};
const UNGUARDED_ROUTES =
  /^(?:api\/(health|jobs)\/|sign-in\/(?:oidc|callback|handoff)\/route\.ts$|branding\/logo\/route\.ts$|sign-out\/route\.ts$)/;
const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const relative = (file: string) =>
  path
    .relative(webDir, file)
    .split(path.sep)
    .join("/")
    .replace(/^app\//, "");

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

function isUseServer(source: ts.SourceFile): boolean {
  const [first] = source.statements;
  return (
    first !== undefined &&
    ts.isExpressionStatement(first) &&
    ts.isStringLiteral(first.expression) &&
    first.expression.text === "use server"
  );
}

function exportedFunctions(source: ts.SourceFile): ts.FunctionDeclaration[] {
  return source.statements.filter(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) &&
      (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ??
        false),
  );
}

/** `const denied = await <guard>(<args>); if (denied) return denied;` → the args' text, else null. */
function guardArguments(
  fn: ts.FunctionDeclaration,
  source: ts.SourceFile,
  guard: string,
): string | null {
  const [first, second] = fn.body?.statements ?? [];
  if (!first || !second || !ts.isVariableStatement(first) || !ts.isIfStatement(second)) return null;
  const [declaration] = first.declarationList.declarations;
  if (
    first.declarationList.declarations.length !== 1 ||
    !declaration ||
    !ts.isIdentifier(declaration.name) ||
    !declaration.initializer ||
    !ts.isAwaitExpression(declaration.initializer)
  ) {
    return null;
  }
  const call = declaration.initializer.expression;
  if (!ts.isCallExpression(call) || call.expression.getText(source) !== guard) return null;
  const name = declaration.name.text;
  const returns =
    second.expression.getText(source) === name &&
    !second.elseStatement &&
    (ts.isReturnStatement(second.thenStatement)
      ? second.thenStatement.expression?.getText(source) === name
      : false);
  if (!returns) return null;
  return call.arguments.map((argument) => argument.getText(source)).join(", ");
}

const EMPLOYEE_ACTIONS: Record<string, readonly string[]> = {
  "me/hours/actions.ts": ["hoursAction", "reloadHoursAction"],
  "me/issue-requests/actions.ts": [
    "createIssueRequestAction",
    "saveIssueRequestAction",
    "submitIssueRequestAction",
    "decideIssueRequestAction",
  ],
  "me/year-end/actions.ts": [
    "saveOwnYearEndAction",
    "uploadYearEndFileAction",
    "yearEndInsuranceEstimateAction",
    "withdrawOwnYearEndAction",
    "requestOwnYearEndReturnAction",
  ],
  "me/payment-requests/actions.ts": [
    "uploadPaymentRequestInvoiceAction",
    "savePaymentRequestAction",
    "decidePaymentRequestAction",
  ],
  "me/leave/actions.ts": ["previewLeave", "submitLeave", "reviewLeave", "requestCancellation"],
  "me/attendance/actions.ts": ["punchAction", "requestCorrectionAction", "reviewCorrectionAction"],
  "contracts/actions.ts": ["decideContractAction"],
  "me/requests/actions.ts": [
    "saveRequestAction",
    "changeRequestAction",
    "reassignRequestAction",
    "previewRouteAction",
  ],
  "me/preapprovals/actions.ts": ["savePreapprovalAction", "changePreapprovalAction"],
  "me/payslips/actions.ts": ["setConsentAction"],
  "me/payslips/terms/actions.ts": ["setNoticeConsentAction"],
  "me/expenses/actions.ts": [
    "saveExpenseReportAction",
    "uploadExpenseReceiptAction",
    "submitCardReceiptAction",
    "withdrawCardReceiptAction",
    "discardExpenseReceiptAction",
    "expenseReportAction",
  ],
  "me/profile/calendar-actions.ts": [
    "issueCalendarFeedAction",
    "updateCalendarFeedAction",
    "revokeCalendarFeedAction",
  ],
  "me/profile/actions.ts": [
    "requestProfileChangeAction",
    "searchProfileBankAction",
    "withdrawProfileChangeAction",
  ],
  "me/onboarding/actions.ts": [
    "saveStepAction",
    "attachOnboardingFileAction",
    "findOnboardingAddressAction",
  ],
};

const actionFiles = [
  ...filesUnder(appDir),
  ...filesUnder(componentsDir).filter((file) => path.basename(file) === "actions.ts"),
]
  .map((file) => ({ file, source: parse(file) }))
  .filter(({ source }) => isUseServer(source));

describe("Server Actions authorize first (23 §3.1)", () => {
  it("finds the Server Action files", () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(15);
    expect(actionFiles.map(({ file }) => relative(file))).toContain(
      "components/app-shell/search/actions.ts",
    );
    for (const name of Object.keys(OWNER_ACTIONS)) {
      expect(actionFiles.map(({ file }) => relative(file))).toContain(name);
    }
  });

  for (const { file, source } of actionFiles) {
    const name = relative(file);
    describe(name, () => {
      const owners = OWNER_ACTIONS[name];
      const functions = exportedFunctions(source);

      it("exports async functions only, each starting with authorizeAction", () => {
        expect(functions.length).toBeGreaterThan(0);
        for (const fn of functions) {
          const label = fn.name?.text ?? "(anonymous)";
          const isAsync =
            fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
          expect(isAsync, label).toBe(true);
          const expected =
            owners === "all" || owners?.includes(label)
              ? '"owner"'
              : name === "me/ai-actions.ts" || name === "connect/ai/actions.ts"
                ? '"ai"'
                : name === "library/actions.ts"
                  ? '"library"'
                  : name === "customers/hours/actions.ts"
                    ? label === "rateAction" ||
                      label === "previewAction" ||
                      label === "estimateAction"
                      ? '"hourRate"'
                      : '"hours"'
                    : name === "customers/profit/actions.ts"
                      ? '"dealProfit"'
                      : name === "customers/actions.ts" || name === "customers/import/actions.ts"
                        ? '"customers"'
                        : EMPLOYEE_ACTIONS[name]?.includes(label)
                          ? '"employee"'
                          : VIEWER_ACTIONS[name]?.includes(label)
                            ? '"viewer"'
                            : name.startsWith("(app)/payroll/")
                              ? '"payroll"'
                              : '"accountant"';
          expect(guardArguments(fn, source, "authorizeAction"), label).toBe(expected);
        }
      });

      if (owners !== undefined && owners !== "all") {
        it("has every 管理者-only action of the table", () => {
          const names = functions.map((fn) => fn.name?.text);
          for (const owner of owners) expect(names, owner).toContain(owner);
        });
      }
    });
  }
});

describe("routes authorize first (23 §3.2)", () => {
  const routes = filesUnder(appDir).filter((file) => path.basename(file) === "route.ts");

  it("has a guard in the table for every route of the users", () => {
    const guarded = routes.map(relative).filter((name) => !UNGUARDED_ROUTES.test(name));
    expect(guarded.sort()).toEqual(Object.keys(ROUTE_GUARDS).sort());
  });

  for (const file of routes) {
    const name = relative(file);
    const expected = ROUTE_GUARDS[name];
    if (expected === undefined) continue;
    it(`${name} starts each handler with authorizeRoute(${expected})`, () => {
      const source = parse(file);
      const handlers = exportedFunctions(source).filter((fn) =>
        HTTP_METHODS.has(fn.name?.text ?? ""),
      );
      expect(handlers.length).toBeGreaterThan(0);
      for (const fn of handlers) {
        expect(guardArguments(fn, source, "authorizeRoute"), fn.name?.text).toBe(expected);
      }
    });
  }
});

describe("payroll pages and inline actions", () => {
  for (const file of filesUnder(appDir)) {
    const name = relative(file);
    const source = parse(file);
    const payroll = name.startsWith("(app)/payroll/");
    if (name.startsWith("(app)/attendance/") && name.endsWith("/page.tsx")) {
      it(name, () => {
        const page = exportedFunctions(source).find((fn) =>
          fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
        );
        expect(page?.body?.statements[0]?.getText(source)).toBe(
          'await requirePageRole("accountant");',
        );
      });
    }
    if (name.startsWith("(app)/settings/request-forms/") && name.endsWith("/page.tsx")) {
      it(name, () => {
        const page = exportedFunctions(source).find((fn) =>
          fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
        );
        expect(page?.body?.statements[0]?.getText(source)).toBe('await requirePageRole("owner");');
      });
    }
    if (name.startsWith("customers/") && name.endsWith("/page.tsx")) {
      it(name, () => {
        const page = exportedFunctions(source).find((fn) =>
          fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
        );
        const role = name.startsWith("customers/hours/")
          ? "hours"
          : name === "customers/stages/page.tsx"
            ? "owner"
            : name.startsWith("customers/orders/") ||
                name.endsWith("orders/new/page.tsx") ||
                name.startsWith("customers/profit/") ||
                name === "customers/deals/[id]/page.tsx"
              ? "dealProfit"
              : "customers";
        expect(page?.body?.statements[0]?.getText(source)).toBe(
          'await requirePageRole("' + role + '");',
        );
      });
    }
    if (payroll && name.endsWith("/page.tsx")) {
      it(name, () => {
        const page = exportedFunctions(source).find((fn) =>
          fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
        );
        const first = page?.body?.statements[0]?.getText(source);
        expect(first).toMatch(/^await requirePageRole\("(payroll|owner)"\)/);
      });
    }
    function visit(node: ts.Node) {
      if (ts.isBlock(node) && node.statements[0]?.getText(source).match(/^["']use server["']/)) {
        it(`${name} inline action`, () => {
          const guard = node.statements[1]?.getText(source);
          expect(guard).toMatch(
            /^(const (?:denied|actor) = )?await authorize(Action)?\("(viewer|accountant|employee|owner|payroll|dealProfit)"\)/,
          );
          if (payroll) expect(guard).toMatch(/"(payroll|owner)"/);
          if (guard?.includes("authorizeAction"))
            expect(node.statements[2]?.getText(source)).toMatch(/^if \(denied\) return denied/);
        });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
});
