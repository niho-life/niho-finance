import { canHandlePayroll, roleAtLeast } from "@niho-finance/db";
import type { CurrentUser } from "../authz";
import type { Access } from "./server";
import { approvedRelease, declaration } from "./declaration";
export function allowed(user: CurrentUser | undefined, access: Access = "owner") {
  if (
    !user ||
    user.state === "unregistered" ||
    user.payrollOnly ||
    (user.role === "employee" && access !== "employee")
  )
    return false;
  return access === "payroll" ? canHandlePayroll(user) : roleAtLeast(user.role, access);
}
export function frameConfig(user: CurrentUser) {
  const own = approvedRelease();
  if (!own) return null;
  const { api, pages } = own.manifest;
  return {
    hash: own.hash,
    routes: api
      .filter((a) => allowed(user, a.access))
      .map(({ method, path }) => ({ method, path })),
    pages: pages.filter((p) => allowed(user, p.access)).map((p) => p.path),
  };
}
export function ownNav(user: CurrentUser | undefined) {
  return declaration.pages
    .filter((p) => p.nav && allowed(user, p.access))
    .map((p) => ({ key: "link" as const, label: p.title, href: `/own/${p.path.slice(1)}` }));
}
export function publicUser(user: CurrentUser) {
  if (user.state !== "registered" || !user.id) return null;
  return { id: user.id, name: user.name, role: user.role, employeeId: user.employeeId ?? null };
}
