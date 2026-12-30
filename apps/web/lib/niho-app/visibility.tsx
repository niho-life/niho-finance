"use client";

import { createContext, type ReactNode } from "react";

export const NihoAppEnabled = createContext(false);

/** サーバー側の layout からは Context の Provider を直接使えないため、ここで包む。 */
export function NihoAppVisibility({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  return <NihoAppEnabled.Provider value={enabled}>{children}</NihoAppEnabled.Provider>;
}
