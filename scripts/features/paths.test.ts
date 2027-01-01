import assert from "node:assert/strict";
import test from "node:test";
import { checkPaths, unusedExceptions } from "./paths.ts";

function inspect(code: string, ...routes: string[]) {
  const file = "apps/web/example.tsx";
  return checkPaths({
    name: "attendance",
    files: [file],
    rewritten: new Map([[file, code]]),
    template: new Map(routes.map((route) => ["apps/web/app/" + route, ""])),
  });
}

void test("API literals are checked even outside a call", () => {
  assert.deepEqual(inspect('const endpoint = "/api/missing"'), [
    "apps/web/example.tsx:1 /api/missing",
  ]);
});

void test("only destinations are checked and a route group can contain the home page", () => {
  assert.deepEqual(
    inspect(
      'const names = ["/ignored"]; const link = <a href="/">Home</a>; router.push("/missing")',
      "(app)/page.tsx",
    ),
    ["apps/web/example.tsx:1 /missing"],
  );
});

void test("a dynamic id must match a segment and the rest of the path must exist", () => {
  assert.deepEqual(
    inspect(
      'fetch(`/api/files/${id}/file?download=1`); fetch(`/api/files/${id}/missing`); fetch("/api/files/file")',
      "api/files/[id]/file/route.ts",
    ),
    ["apps/web/example.tsx:1 /api/files/[id]/missing", "apps/web/example.tsx:1 /api/files/file"],
  );
});

void test("canonical URLs use the same rewrite as the proxy", () => {
  assert.deepEqual(inspect('redirect("/sales/invoices/new")', "(app)/invoices/new/page.tsx"), []);
});

void test("only the first argument and the chosen href branches are destinations", () => {
  assert.deepEqual(
    inspect(
      'window.open("/", "/name"); <Link href={ok ? "/" : "/missing"} />; router.replace("/files/" + id + "/edit")',
      "(app)/page.tsx",
      "files/[id]/page.tsx",
    ),
    ["apps/web/example.tsx:1 /missing", "apps/web/example.tsx:1 /files/[id]/edit"],
  );
});

void test("a stale exception is reported even when its destination now exists", () => {
  const file = "apps/web/app/(app)/employees/page.tsx";
  const used = new Set<string>();
  const plan = {
    name: "attendance",
    files: [file],
    rewritten: new Map([[file, 'redirect("/payroll/employees")']]),
    template: new Map<string, string>(),
  };
  const key = "app/(app)/employees/page.tsx /payroll/employees";
  assert.deepEqual(checkPaths(plan, used), []);
  assert.ok(!unusedExceptions(used).includes(key));
  plan.template.set("apps/web/app/(app)/payroll/employees/page.tsx", "");
  assert.deepEqual(checkPaths(plan), []);
  assert.ok(unusedExceptions(new Set()).includes(key));
});

void test("BooksLink needs no exception because it has no link without books", () => {
  assert.deepEqual(inspect('<BooksLink href="/missing"><Link href="/gone" /></BooksLink>'), [
    "apps/web/example.tsx:1 /gone",
  ]);
});
