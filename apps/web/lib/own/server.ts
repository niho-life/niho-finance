import { ApiError, type DeclaredOperation } from "@niho-finance/api";
import type { z } from "zod";

export { ApiError };
export type UserRole = "owner" | "accountant" | "viewer" | "employee";
export type Access = UserRole | "payroll";
export type CalendarDate = string;
export type OperationName = DeclaredOperation["name"];
type Operation<Name extends OperationName> = Extract<DeclaredOperation, { name: Name }>;
export type OperationInput<Name extends OperationName> = z.input<Operation<Name>["input"]>;
export type OperationOutput<Name extends OperationName> = z.output<Operation<Name>["output"]>;

type Value = string | number | bigint | boolean | null | Date;
export interface OwnQuery {
  <Row extends object = Record<string, unknown>>(
    parts: TemplateStringsArray,
    ...values: Value[]
  ): Promise<Row[]>;
}
export interface OwnSql extends OwnQuery {
  transaction<T>(run: (sql: OwnQuery) => Promise<T>): Promise<T>;
}
export interface Finance {
  user: { id: string; name: string | null; role: UserRole };
  today(): CalendarDate;
  call<Name extends OperationName>(
    this: void,
    name: Name,
    input: OperationInput<NoInfer<Name>>,
    ...options: Operation<Name>["method"] extends "GET"
      ? [options?: { key: string }]
      : [options: { key: string }]
  ): Promise<OperationOutput<Name>>;
  sql: OwnSql;
}

export interface OwnApi<Input = unknown> {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: `/${string}`;
  access?: Access;
  input: z.ZodType<Input>;
  run: (finance: Finance, input: Input) => Promise<unknown>;
}
export function defineOwnApi<Input>(api: OwnApi<Input>): OwnApi {
  return api as OwnApi;
}
export function defineOwn(own: { api: readonly OwnApi[] }) {
  const paths = new Set<string>();
  for (const api of own.api) {
    const key = api.method + " " + api.path;
    if (
      !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(api.method) ||
      !["owner", "accountant", "viewer", "employee", "payroll"].includes(api.access ?? "owner") ||
      paths.has(key) ||
      !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(api.path)
    )
      throw new TypeError("Invalid own API declaration");
    paths.add(key);
  }
  return own;
}
