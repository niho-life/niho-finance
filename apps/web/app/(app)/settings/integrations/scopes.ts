import { features } from "@/features";
// 従業員名簿 belongs to 勤怠 and to 給与: one row either way.
export const SCOPE_RESOURCES = [
  ...new Set(features.flatMap((feature) => feature.scopes ?? [])),
].sort((a, b) => a.order - b.order);
export function isScope(value: string) {
  return SCOPE_RESOURCES.some((resource) => resource.read === value || resource.write === value);
}
