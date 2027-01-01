export function safeNext(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  let decoded = value;
  for (let depth = 0; depth < 5; depth++) {
    if (/\/\/|\\|\p{Cc}|\/sign-in|\/api\/|\/sign-out/iu.test(decoded)) return "/";
    if (!decoded.includes("%")) return value;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return "/";
    }
  }
  return "/";
}
