export interface CalcKey {
  name: string;
  hash: Buffer;
}

export function readEnv(env: NodeJS.ProcessEnv) {
  const { NIHO_FINANCE_CALC_KEYS: config = "", PORT: port = "8080" } = env;
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) throw new Error("PORT must be 0-65535");
  const names = new Map<string, number>();
  const hashes = new Set<string>();
  const keys = config.split(",").map((entry): CalcKey => {
    const match = /^([a-z0-9-]{1,40}):([a-f0-9]{64})$/.exec(entry);
    const [, name, hash] = match ?? [];
    if (!name || !hash)
      throw new Error("NIHO_FINANCE_CALC_KEYS must be comma-separated name:sha256 pairs");
    const count = (names.get(name) ?? 0) + 1;
    if (count > 2 || hashes.has(hash))
      throw new Error("NIHO_FINANCE_CALC_KEYS repeats a hash, or a name more than twice");
    names.set(name, count);
    hashes.add(hash);
    return { name, hash: Buffer.from(hash, "hex") };
  });
  return {
    keys,
    host: env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1",
    port: Number(port),
  };
}
