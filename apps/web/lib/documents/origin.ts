/** A failure with an owner-facing message and its HTTP status. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Refuses requests from another site (`Sec-Fetch-Site: cross-site`): only the app's own pages. */
export function assertSameOrigin(request: Request): void {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    throw new ApiError(403, "ほかのサイトからは操作できません。アプリの画面から操作してください");
  }
}
