import type { ReactNode } from "react";
import { isNihoAppEnabled } from "./enabled";
import { NihoAppVisibility } from "./visibility";

export function BookVisibility({ children }: { children: ReactNode }) {
  return <NihoAppVisibility enabled={isNihoAppEnabled()}>{children}</NihoAppVisibility>;
}
