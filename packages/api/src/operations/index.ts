import type { OperationGroup } from "../operation";
import { features } from "../features";
import * as resources from "../resources";
import { changeOperations } from "./changes";
import { settingsOperations } from "./settings";

const order = new Map<string, number>(
  Object.values(resources).map(({ resource, order }) => [resource, order]),
);
const groups = [
  settingsOperations,
  ...new Set(features.flat()),
  changeOperations,
] as const satisfies readonly OperationGroup[];
export const OPERATION_GROUPS: readonly OperationGroup[] = [...groups].sort(
  (a, b) => (order.get(a.resource) ?? Infinity) - (order.get(b.resource) ?? Infinity),
);
export type DeclaredOperation = Exclude<
  (typeof groups)[number]["operations"][number],
  { scope: null }
>;
