const blocked = /^\/(?:api|_next|sign-in|sign-out)(?:\/|$)/iu;

export function safeNext(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  const hash = value.indexOf("#");
  const fragment = hash < 0 ? "" : value.slice(hash);
  const pathAndQuery = hash < 0 ? value : value.slice(0, hash);
  const queryStart = pathAndQuery.indexOf("?");
  const path = queryStart < 0 ? pathAndQuery : pathAndQuery.slice(0, queryStart);
  const query = queryStart < 0 ? undefined : pathAndQuery.slice(queryStart + 1);
  const params = query?.split("&").filter((part) => {
    const key = new URLSearchParams(part).keys().next().value;
    return key && !/^(?:_rsc$|__next|nxtP|nxtI)/u.test(key);
  });
  const target = path + (params?.length ? "?" + params.join("&") : "") + fragment;
  if (new TextEncoder().encode(target).length > 1024) return "/";
  let decoded = target;
  for (let depth = 0; depth < 5; depth++) {
    if (/\/\/|\\|\p{Cc}/u.test(decoded)) return "/";
    const url = new URL(decoded, "https://example.invalid");
    if (blocked.test(url.pathname) || url.pathname.startsWith("//")) return "/";
    if (!decoded.includes("%")) return target;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return "/";
    }
  }
  return "/";
}
