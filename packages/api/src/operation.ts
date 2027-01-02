import type { CompanyFeatureKey, Db, Tx, UserRole } from "@niho-finance/db";
import type { z } from "zod";
import type { RateLimit } from "./rate-limit";

/** What an 連携先 may be allowed to do: `<resource>:read` or `<resource>:write`. */
export type Scope = `${string}:${"read" | "write"}`;

export interface OperationContext {
  /** Recorded in the audit log. */
  actor: string;
  scopes: readonly string[];
  now: Date;
  /** Whose 先方の番号 (`externalId`) the input and the output mean. */
  integrationId: string;
  keyId?: string;
}

interface Declaration<Input extends z.ZodObject, Output extends z.ZodType> {
  /** `<resource>.<verb>`: in the OpenAPI document, the log and `integration_request`. Never changes. */
  name: string;
  summary: string;
  /** Below `/api/v1`. `{name}` is a property of `input`. */
  path: string;

  /** The least role that may call it as a user (27 §3.2), or `payroll`. */
  access: UserRole | "payroll" | "dealProfit";
  /** Refused while the company has this feature off. */
  feature: CompanyFeatureKey | null;
  /** A `z.strictObject`, at every depth: a misspelled key must not be dropped silently. */
  input: Input;
  output: Output;
  visibleOutput?(body: unknown, scopes: readonly string[]): unknown;
}

interface ReadDeclaration<Input extends z.ZodObject, Output extends z.ZodType> extends Declaration<
  Input,
  Output
> {
  method: "GET";
  conflict?: true;
  /** null admits any read permission. In a list, only the first scope depends on feature. */
  scope: Scope | readonly Scope[] | null;
  transactional?: true;
  run(db: Db, input: z.output<Input>, context: OperationContext): Promise<z.input<Output>>;
}

interface WriteDeclaration<
  Input extends z.ZodObject,
  Output extends z.ZodType<object>,
  Prepared = unknown,
> extends Declaration<Input, Output> {
  method: "POST" | "PUT" | "PATCH";
  scope: Scope;
  bodyLimitMB?: number;
  prepare?(db: Db, input: z.output<Input>, context: OperationContext): Promise<Prepared>;
  /** 201 when it always makes something new. */
  status: 200 | 201;
  /** What the output's `id` is, by the audit log's name. Kept with the request (§5.3). */
  entity: string;
  /** A batch can identify its parent by a path parameter instead of returning an id. */
  entityIdFrom?: keyof z.output<Input> & string;
  /**
   * Everything happens in `tx`, which also holds the request's Idempotency-Key. To refuse, throw:
   * nothing stays.
   */
  run(
    tx: Tx,
    input: z.output<Input>,
    context: OperationContext,
    prepared: Prepared,
  ): Promise<z.input<Output>>;
}

export function scopesOf({ scope }: Operation): readonly Scope[] {
  return scope === null ? [] : typeof scope === "string" ? [scope] : scope;
}

/** A declared operation. `run` takes what `input` returned; only `runOperation` calls it. */
export type ReadOperation = ReadDeclaration<z.ZodObject, z.ZodType>;
export type WriteOperation = WriteDeclaration<z.ZodObject, z.ZodType<object>>;
export type Operation = ReadOperation | WriteOperation;

export function defineOperation<
  Name extends string,
  Input extends z.ZodObject,
  Output extends z.ZodType,
  Permission extends Scope | readonly Scope[] | null,
>(
  operation: ReadDeclaration<Input, Output> & { name: Name; scope: Permission },
): Omit<ReadOperation, "input" | "output"> & {
  name: Name;
  input: Input;
  output: Output;
  scope: Permission;
};
export function defineOperation<
  Name extends string,
  Input extends z.ZodObject,
  Output extends z.ZodType<object>,
  Prepared,
>(
  operation: WriteDeclaration<Input, Output, Prepared> & {
    name: Name;
  } & (z.output<Output> extends { id: string }
      ? unknown
      : { entityIdFrom: keyof z.output<Input> & string }),
): Omit<WriteOperation, "input" | "output"> & { name: Name; input: Input; output: Output };
export function defineOperation(operation: unknown): Operation {
  return operation as Operation;
}

/** The operations on one kind of thing. `label` names its permission in 設定 › 外部連携. */
export interface OperationGroup {
  resource: string;
  label: string;
  /** The names of what it covers, when the label does not say it. */
  contents?: string;
  operations: readonly Operation[];
}

/**
 * Read without an API key, outside `/api/v1`: the key is in the path. Registered by a feature, so
 * that an app without the feature does not have the route.
 */
export interface PublicRoute {
  /** For the log; the path may hold a key. */
  name: string;
  path: string;
  /** Exact paths with explicit methods. The calendar uses a prefix and GET/HEAD. */
  methods?: readonly string[];
  open(
    db: Db,
    config: { apiOrigin?: string; appUrl?: string; wrongAiTokens: RateLimit },
  ): (
    request: Request,
    source: string,
    now: Date,
    onError: (error: unknown) => void,
  ) => Promise<{ status: number; headers?: Record<string, string>; body?: string | null }>;
}
