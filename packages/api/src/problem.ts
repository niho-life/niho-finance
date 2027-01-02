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
