import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
export const manifestOf = (dir: string) => {
  const path = join(dir, "package.json");
  return JSON.parse(readFileSync(path, "utf8")) as {
    name: string;
    version: string;
    license?: string;
  };
};
export function licenseText(dir: string, fallback?: string): string {
  const file = readdirSync(dir).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
  if (!file && fallback) return fallback;
  if (!file) throw new Error(`${dir} has no license file`);
  return readFileSync(join(dir, file), "utf8").trim();
}
