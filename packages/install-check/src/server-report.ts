function oneOf<const T extends string>(...values: T[]) {
  return (value: unknown): value is T =>
    typeof value === "string" && values.some((item) => item === value);
}

function count(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

function platform(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.-]+$/.test(value);
}

const fields = {
  tool: (value: unknown): value is "niho-install-check" => value === "niho-install-check",
  schema: (value: unknown): value is 1 => value === 1,
  os: platform,
  arch: platform,
  docker: oneOf("ok", "missing", "denied", "not_responding"),
  composeMajor: count,
  memoryMiB: count,
  freeDiskMiB: count,
  clock: oneOf("synced", "unsynced", "unknown"),
  updates: oneOf("active", "unknown"),
  registry: oneOf("reachable", "unreachable", "unknown"),
  url: oneOf("ok", "dns", "tls", "no_answer", "not_checked"),
  issuer: oneOf("ok", "failed", "not_checked"),
};

export type ServerReport = {
  [K in keyof typeof fields]: (typeof fields)[K] extends (value: unknown) => value is infer T
    ? T
    : never;
};

function isReport(value: unknown): value is ServerReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([key, check]) => Object.hasOwn(value, key) && check(Reflect.get(value, key)),
    )
  );
}

export function parseServerReport(
  text: string,
): { ok: true; report: ServerReport } | { ok: false } {
  const input = text.trim();
  if (new TextEncoder().encode(input).length > 8192) return { ok: false };
  try {
    const report: unknown = JSON.parse(input);
    if (report && typeof report === "object" && !Object.hasOwn(report, "updates"))
      Object.assign(report, { updates: "unknown" });
    if (isReport(report)) return { ok: true, report };
  } catch {
    return { ok: false };
  }
  return { ok: false };
}
