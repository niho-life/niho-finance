export function routeOwner<T extends { routes?: readonly string[] }>(
  path: string,
  features: readonly T[],
) {
  let owner: T | undefined;
  let length = 0;
  for (const feature of features) {
    for (const prefix of feature.routes ?? []) {
      if (prefix.length > length && (path === prefix || path.startsWith(prefix + "/"))) {
        owner = feature;
        length = prefix.length;
      }
    }
  }
  return owner;
}
