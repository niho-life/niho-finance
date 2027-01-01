import { canHandlePayroll, roleAtLeast } from "@niho-finance/db";
import type { CurrentUser } from "../authz";
import type { Access } from "./server";
import { declaration } from "./declaration";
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
export function ownNav(user: CurrentUser | undefined) {
  return declaration.pages
    .filter((p) => p.nav && allowed(user, p.access))
    .map((p) => ({ key: "link" as const, label: p.title, href: `/own/${p.path.slice(1)}` }));
}
export function publicUser(user: CurrentUser) {
  if (user.state !== "registered" || !user.id) return null;
  return { id: user.id, name: user.name, role: user.role, employeeId: user.employeeId ?? null };
}
