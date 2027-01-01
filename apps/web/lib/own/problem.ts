import { ApiError } from "@niho-finance/api";
import { NextResponse } from "next/server";

export function problem(error: ApiError, status: number = error.status) {
  return NextResponse.json(
    { ...error.toProblem(), status, ...(status === 405 ? { title: "Method Not Allowed" } : {}) },
    {
      status,
      headers: {
        "content-type": "application/problem+json",
        "cache-control": "no-store",
        ...error.headers,
      },
    },
  );
}
export function ownDenial(status: number) {
  return problem(
    status === 401
      ? new ApiError("invalid_key", "ログインを確認してください")
      : new ApiError("insufficient_scope", "この操作を行う権限がありません"),
  );
}
