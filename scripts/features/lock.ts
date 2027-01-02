import { dirname, join } from "node:path";

type Dependencies = Record<string, string>;
export interface Package {
  name?: string;
  license?: string;
  optional?: boolean;
  cpu?: string[];
  os?: string[];
  workspaces?: string[];
  version?: string;
  dependencies?: Dependencies;
  devDependencies?: Dependencies;
  optionalDependencies?: Dependencies;
  peerDependencies?: Dependencies;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  resolved?: string;
  link?: boolean;
  dev?: boolean;
  bundleDependencies?: string[];
}
export type Packages = Record<string, Package>;

export function dependency(packages: Packages, from: string, name: string) {
  for (let dir = from; ; dir = dirname(dir)) {
    const path = join(dir, "node_modules", name);
    if (packages[path]) return path;
    if (!dir || dir === ".") return undefined;
  }
}

export function pruneLock(original: Packages, manifests: Packages) {
  const result: Packages = { ...manifests };
  for (const [path, item] of Object.entries(original)) {
    if (item.link && manifests[item.resolved!]) result[path] = item;
  }
  const queue = Object.keys(manifests);
  for (const from of queue) {
    const item = result[from]!;
    const deps = {
      ...item.dependencies,
      ...item.devDependencies,
      ...item.optionalDependencies,
      ...item.peerDependencies,
    };
    for (const name of Object.keys(deps)) {
      const path = dependency(original, from, name);
      if (!path) {
        if (
          item.bundleDependencies?.includes(name) ||
          item.optionalDependencies?.[name] ||
          item.peerDependenciesMeta?.[name]?.optional
        )
          continue;
        throw new Error("Missing dependency: " + from + " -> " + name);
      }
      const entry = original[path]!;
      if (entry.link && !manifests[entry.resolved!]) throw new Error("Missing workspace: " + name);
      if (result[path]) continue;
      result[path] = entry;
      queue.push(path);
    }
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b, "en")));
}
