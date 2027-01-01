import { ApiError, type DeclaredOperation } from "@niho-finance/api";
import { validateItems, type Items, type Target, type Item } from "./items";
import type { webhookNames } from "@niho-finance/db";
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
export interface Finance {
  values: {
    get<T extends DeclaredTarget>(on: T, id: string): Promise<Values<T>>;
    set<T extends DeclaredTarget>(
      on: T,
      id: string,
      values: { [K in keyof Values<T>]?: Values<T>[K] | null },
    ): Promise<void>;
  };
  user: { id: string; name: string | null; role: UserRole };
  today(this: void): CalendarDate;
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
  run: (finance: Finance, input: Input, key?: string) => Promise<unknown>;
}
export function defineOwnApi<Input>(api: OwnApi<Input>): OwnApi {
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
export type ChangeFinance<N extends OperationName> = Omit<Finance, "user" | "call"> & {
  user: null;
  call<Name extends N>(
    this: void,
    name: Name,
    input: OperationInput<NoInfer<Name>>,
    ...options: Operation<Name>["method"] extends "GET"
      ? [options?: { key: string }]
      : [options: { key: string }]
  ): Promise<Operation<Name>["method"] extends "GET" ? OperationOutput<Name> : { id: string }>;
};
export type Handler = {
  allow: readonly OperationName[];
  payroll?: boolean;
  run: (finance: ChangeFinance<OperationName>, change: Change) => Promise<void>;
};
type Changes = Partial<Record<ChangeName, Handler>>;
type Checked<C extends Partial<Record<ChangeName, readonly OperationName[]>>> = {
  [K in keyof C]: {
    allow: C[K];
    run: (
      finance: ChangeFinance<Extract<C[K], readonly OperationName[]>[number]>,
      change: Change & { name: K },
    ) => Promise<void>;
  } & (K extends "payroll.confirmed"
    ? { payroll: true }
    : Extract<Extract<C[K], readonly OperationName[]>[number], PayrollOperation> extends never
      ? { payroll?: boolean }
      : { payroll: true });
};
export type Page = { path: `/${string}`; title: string; access?: Access; nav?: boolean };
export type Card = { on: Target; title: string; access?: Access };
export type Declaration = {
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
  const C extends Partial<Record<ChangeName, readonly OperationName[]>> = Record<never, never>,
>(own: {
  api?: readonly OwnApi[];
  items?: I;
  pages?: P;
  cards?: D;
  changes?: Checked<C> & Record<Exclude<keyof C, ChangeName>, never>;
}) {
  const api = own.api ?? [];
  const pages = own.pages ?? [];
  const cards = own.cards ?? [];
  validateItems(own.items ?? {});
  const access = ["owner", "accountant", "viewer", "employee", "payroll"];
  const path = /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
  for (const page of pages) {
    if (
      !path.test(page.path) ||
      !page.title.trim() ||
      !access.includes(page.access ?? "owner") ||
      pages.filter((p) => p.path === page.path).length !== 1
    )
      throw new TypeError("Invalid own page");
  }
  for (const card of cards) {
    if (
      !["partner", "invoice", "payable", "entry"].includes(card.on) ||
      !card.title.trim() ||
      !access.includes(card.access ?? "owner") ||
      cards.filter((c) => c.on === card.on).length !== 1
    )
      throw new TypeError("Invalid own card");
  }
  const paths = new Set<string>();
  for (const item of api) {
    const key = item.method + " " + item.path;
    if (
      !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(item.method) ||
      !access.includes(item.access ?? "owner") ||
      paths.has(key) ||
      !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(item.path)
    )
      throw new TypeError("Invalid own API declaration");
    paths.add(key);
  }
  return {
    api,
    items: own.items ?? {},
    pages,
    cards,
    changes: own.changes ?? {},
  } as Declaration & { items: I; pages: P; cards: D };
}
