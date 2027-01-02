import {
  DuplicateExternalIdError,
  isUniqueViolation,
  RevisionConflict,
  SettingsError,
} from "@niho-finance/db";
import { LedgerValidationError, type LedgerErrorCode } from "@niho-finance/ledger";
import { z } from "zod";

import { ApiError } from "./problem";
export * from "./problem";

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
