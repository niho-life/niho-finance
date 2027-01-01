import { features } from "@/features";
export const SCOPE_RESOURCES = features
  .flatMap((feature) => feature.scopes ?? [])
  .sort((a, b) => a.order - b.order);
export function isScope(value: string) {
  return SCOPE_RESOURCES.some((resource) => resource.read === value || resource.write === value);
}
