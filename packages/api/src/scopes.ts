import { scopesOf, type Scope } from "./operation";
import { OPERATION_GROUPS } from "./operations";

export interface ScopeResource {
  resource: string;
  label: string;
  contents: string | null;
  /** `null` when no operation needs it. */
  read: Scope | null;
  write: Scope | null;
}

/** What an 連携先 can be allowed to do, one row per kind of thing (設定 › 外部連携). */
export const SCOPE_RESOURCES: readonly ScopeResource[] = OPERATION_GROUPS.filter((group) =>
  group.operations.some((op) => op.scope !== null),
).map<ScopeResource>((group) => {
  const scope = (access: "read" | "write") =>
    group.operations.flatMap(scopesOf).find((scope) => scope === `${group.resource}:${access}`) ??
    null;
  return {
    resource: group.resource,
    label: group.label,
    contents: group.contents ?? null,
    read: scope("read"),
    write: scope("write"),
  };
});

const SCOPES: ReadonlySet<string> = new Set(
  SCOPE_RESOURCES.flatMap(({ read, write }) => [read, write].filter((scope) => scope !== null)),
);

export function isScope(value: string): value is Scope {
  return SCOPES.has(value);
}

export function canRead(scopes: readonly string[]): boolean {
  return scopes.some((scope) => isScope(scope) && scope.endsWith(":read"));
}
