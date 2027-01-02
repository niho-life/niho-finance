import {
  DuplicateExternalIdError,
  isUniqueViolation,
  RevisionConflict,
  SettingsError,
} from "@niho-finance/db";
import { LedgerValidationError, type LedgerErrorCode } from "@niho-finance/ledger";
import { z } from "zod";

/** Every `code` of an error and its HTTP status (27 §5.5). Codes are only ever added. */
export const ERROR_STATUS = {
  invalid_request: 400,
  invalid_key: 401,
  insufficient_scope: 403,
  feature_disabled: 403,
  not_found: 404,
  idempotency_mismatch: 409,
  duplicate_external_id: 409,
  period_closed: 409,
  conflict: 409,
  cursor_expired: 410,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rejected: 422,
  rate_limited: 429,
  internal_error: 500,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;

const STATUS_TITLES: Readonly<Record<(typeof ERROR_STATUS)[ErrorCode], string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  410: "Gone",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
};

/** The body of an error: RFC 9457 with `code`, `errors` and, for a duplicate, `existingId`. */
export const problemSchema = z
  .object({
    title: z.string(),
    status: z.int(),
    code: z.enum(Object.keys(ERROR_STATUS) as ErrorCode[]),
    detail: z.string().describe("状態と戻り方（日本語）"),
    errors: z
      .array(z.object({ field: z.string(), message: z.string() }))
      .optional()
      .describe("項目ごとの理由。field は lines.0.amount のように書く"),
    existingId: z.string().optional().describe("duplicate_external_id: 同じ番号を持つ物の ID"),
  })
  .meta({ id: "Problem" });
type Problem = z.output<typeof problemSchema>;

/** A refusal. `message` is owner-facing Japanese: what is wrong and how to get back. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly extra: Pick<Problem, "errors" | "existingId">;
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    code: ErrorCode,
    message: string,
    extra: Pick<Problem, "errors" | "existingId"> = {},
    headers: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.extra = extra;
    this.headers = headers;
  }

  get status() {
    return ERROR_STATUS[this.code];
  }

  toProblem(): Problem {
    const { status, code } = this;
    return { title: STATUS_TITLES[status], status, code, detail: this.message, ...this.extra };
  }
}

const SHAPE_ERROR = "形式が正しくありません";

/** What the API's own schemas say, in place of Zod's messages. */
export const inputMessage: z.core.$ZodErrorMap = (issue) => {
  if (issue.code === "invalid_type") {
    return issue.input === undefined ? "必須の項目です" : `${SHAPE_ERROR}（${issue.expected}）`;
  }
  if (issue.code === "invalid_value") {
    return `次のどれかにしてください: ${issue.values.map(String).join("、")}`;
  }
  if (issue.code === "too_small") return `${String(issue.minimum)} 以上にしてください`;
  if (issue.code === "too_big") return `${String(issue.maximum)} 以下にしてください`;
  return SHAPE_ERROR;
};

/** Our messages are Japanese; an English one is Zod's own, from a schema of packages/db. */
const OWNER_FACING = /[^\x20-\x7e\s]/;

export function safeFieldName(name: string): string {
  return /^[A-Za-z0-9_]{1,40}$/.test(name) ? name : "";
}

function fromZodError(error: z.ZodError): ApiError {
  const errors = error.issues.flatMap((issue) => {
    const at = (...more: string[]) => [...issue.path.map(String), ...more].join(".");
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => ({
        field: safeFieldName(key) ? at(key) : "",
        message: "この項目は受け取れません",
      }));
    }
    const message = OWNER_FACING.test(issue.message) ? issue.message : SHAPE_ERROR;
    return [{ field: at(), message }];
  });
  return new ApiError("invalid_request", "入力を確かめてください", { errors });
}

const PERIOD_CODES: readonly LedgerErrorCode[] = [
  "PERIOD_LOCKED",
  "FISCAL_YEAR_CLOSED",
  "FISCAL_YEAR_CLOSING",
];

/** The repository reports the form's fields. Keep the row index, translate the leaf. */
export function apiField(field: string): string {
  const parts = field.split(".").map((part) => (part === "detailLines" ? "lines" : part));
  const leaf = parts.pop()!;
  const names: Record<string, string> = {
    accountId: "accountCode",
    revenueAccountId: "revenueAccountCode",
    segmentId: "segmentCode",
    counterpart: "walletId",
    recipientPartnerId: "partnerId",
    defaultAccountId: "defaultAccountCode",
    defaultSegmentId: "defaultSegmentCode",
  };
  if (
    leaf === "subAccountId" ||
    leaf === "kind" ||
    leaf === "sourceInvoiceId" ||
    leaf === "memoTagIds"
  )
    return parts.join(".");
  return [...parts, Object.hasOwn(names, leaf) ? names[leaf] : leaf].join(".");
}

/** What the functions of packages/db throw, as the API answers it; `null` when it is a bug. */
export function toApiError(error: unknown): ApiError | null {
  if (error instanceof ApiError) return error;
  if (error instanceof z.ZodError) return fromZodError(error);
  if (error instanceof DuplicateExternalIdError) {
    return new ApiError("duplicate_external_id", error.message, { existingId: error.entityId });
  }
  if (error instanceof RevisionConflict) return new ApiError("conflict", error.message);
  if (error instanceof SettingsError) {
    const errors = error.field
      ? [{ field: apiField(error.field), message: error.message }]
      : undefined;
    return new ApiError("rejected", error.message, errors && { errors });
  }
  if (error instanceof LedgerValidationError) {
    const code = PERIOD_CODES.some((item) => error.has(item)) ? "period_closed" : "rejected";
    const messages = [...new Set(error.errors.map((item) => item.message))];
    const errors = error.errors.flatMap(({ field, message }) =>
      field ? [{ field: apiField(field), message }] : [],
    );
    return new ApiError(code, messages.join(" / "), errors.length > 0 ? { errors } : {});
  }
  if (isUniqueViolation(error)) {
    return new ApiError("conflict", "同じ内容がすでにあります。一覧で確かめてください");
  }
  return null;
}
