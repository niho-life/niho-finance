import type { OperationGroup, PublicRoute } from "../operation";
import { features } from "../features";
import * as resources from "../resources";
import { changeOperations } from "./changes";

const order = new Map<string, number>(
  Object.values(resources).map(({ resource, order }) => [resource, order]),
);
const isGroup = <T extends OperationGroup | PublicRoute>(
  item: T,
): item is Exclude<T, PublicRoute> => "operations" in item;
const groups = [
  ...new Set(features.flat().filter(isGroup)),
  changeOperations,
] as const satisfies readonly OperationGroup[];
export const OPERATION_GROUPS: readonly OperationGroup[] = [...groups].sort(
  (a, b) => (order.get(a.resource) ?? Infinity) - (order.get(b.resource) ?? Infinity),
);
export type DeclaredOperation = Exclude<
  (typeof groups)[number]["operations"][number],
  { scope: null }
>;
