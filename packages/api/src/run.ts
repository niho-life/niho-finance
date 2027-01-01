import { createHash } from "node:crypto";
import {
  answerIntegrationRequest,
  claimIntegrationRequest,
  getCompanyFeatures,
  integrationActor,
  recordIntegrationKeyUse,
  runInTransaction,
  type Db,
  type IntegrationCaller,
} from "@niho-finance/db";
import { ApiError, inputMessage } from "./errors";
import type { Operation, OperationContext, WriteOperation } from "./operation";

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
 * anything else, also when the answer is one that was kept (27-platform §5.1).
 */
export async function runOperation(
  db: Db,
  operation: Operation,
  { caller, readInput, idempotencyKey, now }: OperationCall,
): Promise<OperationResult> {
  await authorize(db, operation, caller);
  await recordIntegrationKeyUse(db, caller, now);

  const raw = await readInput();
  const input = operation.input.parse(raw, { error: inputMessage });
  assertText(raw);
  const { integrationId } = caller;
  const context = { actor: integrationActor(integrationId), integrationId };

  if (operation.method === "GET") {
    const body = checkedOutput(operation, await operation.run(db, input, context));
    return { status: 200, body, replayed: false };
  }
  if (idempotencyKey === null || !/^[\x20-\x7e]{1,200}$/.test(idempotencyKey)) {
    throw new ApiError(
      "invalid_request",
      "Idempotency-Key を 1〜200 文字の半角の英数字と記号で付けてください",
    );
  }
  const claim = {
    integrationId,
    idempotencyKey,
    operation: operation.name,
    requestSha256: requestSha256(operation, raw),
  };
  return write(db, operation, input, context, claim);
}

async function authorize(
  db: Db,
  operation: Operation,
  { scopes }: IntegrationCaller,
): Promise<void> {
  const features = await getCompanyFeatures(db);
  if (!features.externalApi || (operation.feature && !features[operation.feature])) {
    throw new ApiError(
      "feature_disabled",
      "この機能は使わない設定になっています。設定 › 使う機能 で確かめてください",
    );
  }
  if (!scopes.includes(operation.scope)) {
    throw new ApiError(
      "insufficient_scope",
      `権限 ${operation.scope} がありません。設定 › 連携 で確かめてください`,
    );
  }
}

/** 27-platform §5.3: the key's row, the write and the kept answer are one transaction. */
function write(
  db: Db,
  operation: WriteOperation,
  input: Record<string, unknown>,
  context: OperationContext,
  claim: Parameters<typeof claimIntegrationRequest>[1],
): Promise<OperationResult> {
  return runInTransaction(db, async (tx) => {
    const result = await claimIntegrationRequest(tx, claim);
    if ("earlier" in result) {
      const { requestSha256, entityId, status, response } = result.earlier;
      if (requestSha256 !== claim.requestSha256) {
        throw new ApiError(
          "idempotency_mismatch",
          "この Idempotency-Key は別の要求で使われています。新しいキーで送ってください",
        );
      }
      return {
        status: status ?? operation.status,
        body: response ?? { id: entityId },
        replayed: true,
      };
    }
    const body = checkedOutput(operation, await operation.run(tx, input, context)) as {
      id: string;
    };
    await answerIntegrationRequest(tx, result.claimed, {
      entity: operation.entity,
      entityId: body.id,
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

/** PostgreSQL cannot store NUL, nor half of a surrogate pair. `raw` has passed a strict schema. */
function assertText(raw: unknown, path: readonly string[] = []): void {
  if (typeof raw === "string" && /\0|\p{Surrogate}/u.test(raw)) {
    const message = "使えない文字があります";
    throw new ApiError("invalid_request", message, {
      errors: [{ field: path.join("."), message }],
    });
  }
  if (typeof raw !== "object" || raw === null) return;
  for (const [key, value] of Object.entries(raw)) assertText(value, [...path, key]);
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
