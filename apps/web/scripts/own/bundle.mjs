import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
export function checkBundle(folder) {
  const files = readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".js"));
  if (!files.length) throw new Error("own: missing client bundles");
  for (const file of files) {
    const code = readFileSync(join(folder, file), "utf8");
    if (
      /OWN_DATABASE_URL|NIHO_FINANCE_APP_DATABASE_URL|Invalid own API declaration|niho_finance_own|#finance\/server|\/own\/server\.ts|@niho-finance\/db|\/generated\/prisma\//.test(
        code,
      )
    )
      throw new Error("own: server code in " + file);
  }
}
export function checkServer(folder) {
  const files = readdirSync(folder, { recursive: true }).filter((file) =>
    /\.[cm]?js$|\.map$|\.nft\.json$/.test(file),
  );
  if (!files.length) throw new Error("own: missing server bundles");
  for (const file of files) {
    const code = readFileSync(join(folder, file), "utf8");
    if (
      /(?:\.own\/(?:source\/)?|(?:samples\/)?own(?:-employees)?\/)server\.ts|\.own\/dist\/server\.mjs|#finance\/server/.test(
        code,
      )
    )
      throw new Error("own: company server in " + file);
  }
}
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  checkBundle(resolve(import.meta.dirname, "../../.next/static/chunks"));
  checkServer(resolve(import.meta.dirname, "../../.next/server"));
}
