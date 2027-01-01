import { DuplicateExternalIdError, SettingsError } from "@niho-finance/db";
import { LedgerValidationError } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ApiError, inputMessage, toApiError } from "../src/errors";
import { RateLimit } from "../src/rate-limit";

describe("業務のエラーを API の応答に直す", () => {
  it("設定のエラーは 422 で、利用者向けの文と項目をそのまま渡す", () => {
    const error = toApiError(new SettingsError("名前を入力してください", { field: "name" }));
    expect(error?.toProblem()).toEqual({
      title: "Unprocessable Content",
      status: 422,
      code: "rejected",
      detail: "名前を入力してください",
      errors: [{ field: "name", message: "名前を入力してください" }],
    });
  });

  it("締めた期間だけ 409 period_closed、ほかの台帳のエラーは 422", () => {
    const closed = new LedgerValidationError([
      { code: "PERIOD_LOCKED", message: "この日は締めてあります", field: "entryDate" },
    ]);
    expect(toApiError(closed)?.toProblem()).toMatchObject({
      status: 409,
      code: "period_closed",
      detail: "この日は締めてあります",
      errors: [{ field: "entryDate" }],
    });
    const unbalanced = new LedgerValidationError([
      { code: "UNBALANCED", message: "貸借が合いません" },
    ]);
    expect(toApiError(unbalanced)?.toProblem()).toEqual({
      title: "Unprocessable Content",
      status: 422,
      code: "rejected",
      detail: "貸借が合いません",
    });
  });

  it("先方の番号の重なりは、持っている物の ID を返す", () => {
    expect(toApiError(new DuplicateExternalIdError("K-1", "01ABC"))?.toProblem()).toMatchObject({
      status: 409,
      code: "duplicate_external_id",
      existingId: "01ABC",
    });
  });

  it("入力のエラーは項目ごとに、日本語で返す", () => {
    const schema = z.strictObject({
      lines: z.array(z.strictObject({ amount: z.int().min(1), kind: z.enum(["a", "b"]) })),
      name: z.string(),
    });
    const parsed = schema.safeParse(
      { lines: [{ amount: 0, kind: "c", memo: "x" }] },
      { error: inputMessage },
    );
    expect(toApiError(parsed.error)?.toProblem().errors).toEqual([
      { field: "lines.0.amount", message: "1 以上にしてください" },
      { field: "lines.0.kind", message: "次のどれかにしてください: a、b" },
      { field: "lines.0.memo", message: "この項目は受け取れません" },
      { field: "name", message: "必須の項目です" },
    ]);
    // From a schema of packages/db, whose own messages are English unless we wrote them.
    const inner = z.string().max(3).safeParse("long");
    expect(toApiError(inner.error)?.toProblem().errors).toEqual([
      { field: "", message: "形式が正しくありません" },
    ]);
  });

  it("想定外のエラーは null（中身を外に出さない）", () => {
    expect(toApiError(new TypeError("secret"))).toBeNull();
    expect(toApiError("secret")).toBeNull();
    expect(toApiError(new ApiError("not_found", "見つかりません"))?.status).toBe(404);
  });
});

describe("1 分あたりの上限", () => {
  it("上限に達したら残りの秒数を返し、次の 1 分で戻る", () => {
    const limit = new RateLimit(2);
    const at = (ms: number) => new Date(1_000_000 + ms);
    for (const ms of [0, 1_000]) {
      expect(limit.retryAfter("a", at(ms))).toBeNull();
      limit.add("a");
    }
    expect(limit.retryAfter("a", at(1_500))).toBe(59);
    expect(limit.retryAfter("b", at(1_500))).toBeNull();
    expect(limit.retryAfter("a", at(60_000))).toBeNull();
  });
});
