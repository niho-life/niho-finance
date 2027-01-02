import { createHash } from "node:crypto";
import {
  answerIntegrationRequest,
  canHandlePayroll,
  canHandleDealProfit,
  roleAtLeast,
  OWN_INTEGRATION_ID,
  type UserRole,
  claimIntegrationRequest,
  getCompanyFeatures,
  integrationActor,
  INTEGRATION_KEY_PATTERN,
  recordIntegrationKeyUse,
  runInTransaction,
  type Db,
  type IntegrationCaller,
} from "@niho-finance/db";
import { ApiError, inputMessage, safeFieldName } from "./errors";
import { OPERATION_GROUPS } from "./operations";
import { canRead } from "./scopes";
import { scopesOf, type Operation, type OperationContext, type WriteOperation } from "./operation";

export interface OperationCall {
  /** Whose key it is, looked up for this call. */
  caller: IntegrationCaller;
  /** Called only once the caller is allowed to run the operation. */
  readInput: () => unknown;
  idempotencyKey: string | null;
  now: Date;
}

export interface OperationResult {
  status: number;
  body: unknown;
  /** The write happened in an earlier request: this is its answer. */
  replayed: boolean;
}

/**
 * Runs an operation for an 連携先. What the company and the 連携先 allow now is checked before
 * the input is read, also when the answer is one that was kept (27-platform §5.1).
 */
export async function runOperation(
  db: Db,
  operation: Operation,
  { caller, readInput, idempotencyKey, now }: OperationCall,
): Promise<OperationResult> {
  await recordIntegrationKeyUse(db, caller, now);
  return execute(
    db,
    operation,
    {
      actor: integrationActor(caller.integrationId),
      integrationId: caller.integrationId,
      scopes: caller.scopes,
      now,
    },
    readInput,
    idempotencyKey,
  );
}

export interface OperationUser {
  email: string;
  role: UserRole;
  payrollAccess?: boolean;
  customerAccess?: boolean;
  payrollOnly?: boolean;
  change?: boolean;
}

export function changeUser(payroll: boolean): OperationUser {
  return {
    email: integrationActor(OWN_INTEGRATION_ID),
    role: "owner",
    payrollAccess: payroll,
    change: true,
  };
}
export async function runChangeOperation(
  db: Db,
  allow: readonly string[],
  payroll: boolean,
  changeId: string,
  name: string,
  input: unknown,
  key: string | null,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const operation = OPERATION_GROUPS.flatMap((group) => group.operations).find(
    (item) => item.name === name,
  );
  if (
    !operation ||
    operation.scope === null ||
    !allow.includes(name) ||
    (!payroll && operation.access === "payroll")
  )
    throw new ApiError("insufficient_scope", "この操作を行う権限がありません");
  if (operation.method !== "GET" && !key)
    throw new ApiError("invalid_request", "キーを指定してください");
  const user = changeUser(payroll);
  const result = await runUserOperation(
    db,
    user,
    name,
    input,
    key ? `change:${changeId}:${key}` : null,
    signal,
  );
  if (operation.method === "GET") return result;
  const id = operation.entityIdFrom
    ? (input as Record<string, unknown>)[operation.entityIdFrom]
    : (result.body as { id: string }).id;
  return { ...result, body: { id } };
}
export async function runUserOperation(
  db: Db,
  user: OperationUser,
  name: string,
  input: unknown,
  key: string | null,
  signal?: AbortSignal,
) {
  const operation = OPERATION_GROUPS.flatMap((group) => group.operations).find(
    (item) => item.name === name,
  );
  if (!operation || operation.scope === null)
    throw new ApiError("not_found", "操作が見つかりません");
  return execute(
    db,
    operation,
    {
      actor: user.email,
      integrationId: OWN_INTEGRATION_ID,
      // What their screens show them: 従業員名簿 has the emails, 給与 needs its own access.
      scopes: [
        "employees:read",
        ...(canHandlePayroll(user) && (!user.change || user.payrollAccess) ? ["payroll:read"] : []),
      ],
      now: new Date(),
    },
    () => input,
    key,
    user,
    signal,
  );
}

async function execute(...call: Parameters<typeof perform>): Promise<OperationResult> {
  const [, operation, { scopes }] = call;
  const result = await perform(...call);
  return operation.visibleOutput
    ? { ...result, body: operation.visibleOutput(result.body, scopes) }
    : result;
}

async function perform(
  db: Db,
  operation: Operation,
  context: OperationContext,
  readInput: () => unknown,
  idempotencyKey: string | null,
  user?: OperationUser,
  signal?: AbortSignal,
): Promise<OperationResult> {
  await authorize(db, operation, context.scopes, user);
  signal?.throwIfAborted();

  assertText(idempotencyKey, "Idempotency-Key");
  if (
    operation.method !== "GET" &&
    (typeof idempotencyKey !== "string" || !/^[\x20-\x7e]{1,200}$/.test(idempotencyKey))
  ) {
    throw new ApiError(
      "invalid_request",
      "Idempotency-Key を 1〜200 文字の半角の英数字と記号で付けてください",
    );
  }
  const raw = await readInput();
  assertText(raw);
  const input = operation.input.parse(raw, { error: inputMessage });
  const { integrationId } = context;

  if (operation.method === "GET") {
    const read = async (client: Db) =>
      checkedOutput(operation, await operation.run(client, input, context));
    const body = operation.transactional ? await runInTransaction(db, read) : await read(db);
    return { status: 200, body, replayed: false };
  }
  const claim = {
    integrationId,
    idempotencyKey: idempotencyKey!,
    change: user?.change === true,
    operation: operation.name,
    requestSha256: requestSha256(operation, raw),
  };
  // A retry must see its saved answer before checking the file or its number again.
  if (operation.prepare) {
    const earlier = await db.integrationRequest.findUnique({
      where: {
        integrationId_idempotencyKey: { integrationId, idempotencyKey: claim.idempotencyKey },
      },
    });
    if (earlier) return replay(operation, claim, earlier);
  }
  const prepared = await operation.prepare?.(db, input, context);
  signal?.throwIfAborted();
  return write(db, operation, input, context, claim, prepared, signal);
}

async function authorize(
  db: Db,
  operation: Operation,
  scopes: readonly string[],
  user?: OperationUser,
): Promise<void> {
  const features = await getCompanyFeatures(db);
  const required = scopesOf(operation);
  const holds = (scope: string) => scopes.includes(scope);
  const featureOff = operation.feature && !features[operation.feature];
  const usable = featureOff ? required.slice(1) : required;
  const allowed = user
    ? !featureOff || usable.length > 0
    : operation.scope === null
      ? canRead(scopes)
      : usable.some(holds);
  if (
    (!user && !features.externalApi) ||
    (featureOff && !allowed && (required.length <= 1 || required.some(holds)))
  ) {
    throw new ApiError(
      "feature_disabled",
      "この機能は使わない設定になっています。設定 › 使う機能 で確かめてください",
    );
  }
  if (user) {
    const permitted =
      operation.access === "payroll"
        ? canHandlePayroll(user)
        : operation.access === "dealProfit"
          ? canHandleDealProfit(user)
          : roleAtLeast(user.role, operation.access);
    if (!permitted || user.payrollOnly || user.role === "employee")
      throw new ApiError("insufficient_scope", "この操作を行う権限がありません");
    return;
  }
  if (!allowed) {
    const label = operation.scope ? required.join(" または ") : "読み取り";
    throw new ApiError(
      "insufficient_scope",
      `権限 ${label} がありません。設定 › 外部連携 で確かめてください`,
    );
  }
}

/** 27-platform §5.3: the key's row, the write and the kept answer are one transaction. */
function write(
  db: Db,
  operation: WriteOperation,
  input: Record<string, unknown>,
  context: OperationContext,
  claim: Parameters<typeof claimIntegrationRequest>[1] & { change: boolean },
  prepared: unknown,
  signal?: AbortSignal,
): Promise<OperationResult> {
  return runInTransaction(db, async (tx) => {
    const { change: _, ...request } = claim;
    const result = await claimIntegrationRequest(tx, request);
    if ("earlier" in result) return replay(operation, claim, result.earlier);
    signal?.throwIfAborted();
    const body = checkedOutput(operation, await operation.run(tx, input, context, prepared)) as {
      id?: string;
    };
    const entityId = operation.entityIdFrom ? input[operation.entityIdFrom] : body.id;
    if (typeof entityId !== "string")
      throw new TypeError(`Missing entity id for ${operation.name}`);
    signal?.throwIfAborted();
    await answerIntegrationRequest(tx, result.claimed, {
      entity: operation.entity,
      entityId,
      status: operation.status,
      response: body,
    });
    return { status: operation.status, body, replayed: false };
  });
}

/** An output that does not match is a bug of ours, not of the caller: a plain error, no ZodError. */
function checkedOutput(operation: Operation, output: unknown): unknown {
  const result = operation.output.safeParse(output);
  if (result.success) return result.data;
  const at = result.error.issues.map((issue) => issue.path.join(".")).join(", ");
  throw new TypeError(`The output of ${operation.name} does not match at: ${at}`);
}

/** Check even unknown fields before schema validation. Untrusted JSON can be deeply nested. */
export function assertText(raw: unknown, field = ""): void {
  const pending = [{ value: raw, field }];
  let invalidField: string | undefined;
  while (pending.length > 0) {
    const { value, field } = pending.pop()!;
    if (typeof value === "string") {
      if (INTEGRATION_KEY_PATTERN.test(value)) {
        throw new ApiError("invalid_request", "キーは Authorization だけに付けてください");
      }
      // PostgreSQL cannot store NUL, nor half of a surrogate pair.
      if (/\0|\p{Surrogate}/u.test(value)) invalidField ??= field;
    } else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        const name = safeFieldName(key);
        pending.push({ value: item, field: name && field ? `${field}.${name}` : name });
        pending.push({ value: key, field: "" });
      }
    }
  }
  if (invalidField !== undefined) {
    const message = "使えない文字があります";
    throw new ApiError("invalid_request", message, { errors: [{ field: invalidField, message }] });
  }
}

/**
 * What the request asks for: the operation and its input, the values in the path included, so that
 * the same body for another target is another request. The order of the keys does not matter.
 */
function requestSha256(operation: Operation, raw: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify([operation.name, sorted(raw)]))
    .digest("hex");
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, sorted(item)]),
  );
}

function replay(
  operation: WriteOperation,
  claim: Parameters<typeof claimIntegrationRequest>[1] & { change: boolean },
  earlier: Extract<
    Awaited<ReturnType<typeof claimIntegrationRequest>>,
    { earlier: unknown }
  >["earlier"],
): OperationResult {
  const { requestSha256, entityId, status, response } = earlier;
  if (requestSha256 !== claim.requestSha256) {
    throw new ApiError(
      "idempotency_mismatch",
      "この Idempotency-Key は別の要求で使われています。新しいキーで送ってください",
    );
  }
  if (claim.integrationId === OWN_INTEGRATION_ID && response === null && !claim.change)
    throw new ApiError(
      "conflict",
      "保存した応答の期限が過ぎました。登録済みの内容を確認してください",
    );
  return {
    status: status ?? operation.status,
    body: response ?? { id: entityId },
    replayed: true,
  };
}
