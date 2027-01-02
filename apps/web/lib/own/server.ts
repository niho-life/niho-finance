import type { DeclaredOperation } from "@niho-finance/api";
import type { Items, Target, Item } from "./items";
import type { webhookNames } from "@niho-finance/db";
import type { z } from "zod";

export { ApiError } from "@niho-finance/api/problem";
import type { Tables } from "./contract";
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
export type { Target, Item };
export interface OwnItems {
  fields: Items;
}
type CompanyItems = OwnItems extends { declared: infer I } ? I : Record<never, never>;
export type DeclaredTarget = Extract<keyof CompanyItems, Target>;
type Fields<T extends Target> = T extends keyof CompanyItems
  ? Extract<CompanyItems[T], readonly Item[]>[number]
  : never;
type ValueOf<F> = F extends { type: "check" }
  ? boolean
  : F extends { type: "select"; options: readonly (infer O)[] }
    ? O
    : string;
export type Values<T extends Target> = { [F in Fields<T> as F["key"]]?: ValueOf<F> };
type Permission<Name extends string, Mode extends string> =
  Name | `own:${Mode}` | `values:${Mode}:${Target}`;
export type Allow = Permission<OperationName, "read" | "write">;
type Targets<A, M extends string> = {
  [T in DeclaredTarget]: `values:${M}:${T}` extends A ? T : never;
}[DeclaredTarget];
export interface Finance<A extends Allow = Allow> {
  values: {
    get<T extends Targets<A, "read">>(on: T, id: string): Promise<Values<T>>;
    set<T extends Targets<A, "write">>(
      on: T,
      id: string,
      values: { [K in keyof Values<T>]?: Values<T>[K] | null },
    ): Promise<void>;
  };
  user: { id: string; name: string | null; role: UserRole };
  today(this: void): CalendarDate;
  call<Name extends Extract<A, OperationName>>(
    this: void,
    name: Name,
    input: OperationInput<NoInfer<Name>>,
    ...options: Operation<Name>["method"] extends "GET"
      ? [options?: { key: string }]
      : [options: { key: string }]
  ): Promise<OperationOutput<Name>>;
  sql: Extract<A, "own:read" | "own:write"> extends never ? never : OwnSql;
}

type Read = Permission<Extract<DeclaredOperation, { method: "GET" }>["name"], "read">;
type ApiBase<Input, A extends Allow> = {
  allow: readonly A[];
  path: `/${string}`;
  title?: string;
  access?: Access;
  input: z.ZodType<Input>;
};
type GetApi<Input, A extends Allow> = ApiBase<Input, A> & {
  method: "GET";
  run: (finance: Finance<A>, input: Input) => Promise<unknown>;
};
type WriteApi<Input, A extends Allow> = ApiBase<Input, A> & {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  run: (finance: Finance<A>, input: Input, key: string) => Promise<unknown>;
};
export type OwnApi<Input = unknown, A extends Allow = Allow> =
  GetApi<Input, A> | WriteApi<Input, A>;
export function defineOwnApi<Input, const A extends Read>(
  api: GetApi<Input, A>,
): GetApi<unknown, Allow>;
export function defineOwnApi<Input, const A extends Allow>(
  api: WriteApi<Input, A>,
): WriteApi<unknown, Allow>;
export function defineOwnApi<Input, const A extends Allow>(api: OwnApi<Input, A>): OwnApi {
  return api as OwnApi;
}
export type ChangeName = (typeof webhookNames)[number];
export type Change = {
  id: string;
  name: ChangeName;
  entity: string;
  entityId: string;
  relatedId: string | null;
  occurredAt: string;
};
type PayrollOperation = Extract<DeclaredOperation, { access: "payroll" }>["name"];
export type ChangeFinance<N extends Allow> = Omit<Finance<N>, "user" | "call"> & {
  user: null;
  call<Name extends Extract<N, OperationName>>(
    this: void,
    name: Name,
    input: OperationInput<NoInfer<Name>>,
    ...options: Operation<Name>["method"] extends "GET"
      ? [options?: { key: string }]
      : [options: { key: string }]
  ): Promise<Operation<Name>["method"] extends "GET" ? OperationOutput<Name> : { id: string }>;
};
export type Handler = {
  allow: readonly Allow[];
  payroll?: boolean;
  run: (finance: ChangeFinance<Allow>, change: Change) => Promise<void>;
};
type Changes = Partial<Record<ChangeName, Handler>>;
type Checked<C extends Partial<Record<ChangeName, readonly Allow[]>>> = {
  [K in keyof C]: {
    allow: C[K];
    run: (
      finance: ChangeFinance<Extract<C[K], readonly Allow[]>[number]>,
      change: Change & { name: K },
    ) => Promise<void>;
  } & (K extends "payroll.confirmed"
    ? { payroll: true }
    : Extract<Extract<C[K], readonly Allow[]>[number], PayrollOperation> extends never
      ? { payroll?: boolean }
      : { payroll: true });
};
export type Page = { path: `/${string}`; title: string; access?: Access; nav?: boolean };
export type Card = { on: Target; title: string; access?: Access };
export type Declaration = {
  tables: Tables;
  api: readonly OwnApi[];
  items: Items;
  pages: readonly Page[];
  cards: readonly Card[];
  changes: Changes;
};
export function defineOwn<
  const I extends Items = Record<never, never>,
  const P extends readonly Page[] = [],
  const D extends readonly Card[] = [],
  const C extends Partial<Record<ChangeName, readonly Allow[]>> = Record<never, never>,
>(own: {
  tables?: Tables;
  api?: readonly OwnApi[];
  items?: I;
  pages?: P;
  cards?: D;
  changes?: Checked<C> & Record<Exclude<keyof C, ChangeName>, never>;
}) {
  return {
    api: [],
    items: {},
    pages: [],
    cards: [],
    changes: {},
    tables: {},
    ...own,
  } as Declaration & { items: I; pages: P; cards: D };
}
