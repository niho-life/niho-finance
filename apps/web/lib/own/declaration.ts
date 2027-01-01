import own from "@/.own/server";
import type { Declaration } from "./server";
export const declaration: Declaration = {
  api: [],
  items: {},
  pages: [],
  cards: [],
  changes: {},
  ...(own as Partial<Declaration>),
};
