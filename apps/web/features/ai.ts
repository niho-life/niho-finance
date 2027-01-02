import { createElement } from "react";
import { AI_CLIENTS, aiConnections, aiUnavailable } from "@niho-finance/db";
import { selfServiceIdentity } from "@/lib/authz";
import { aiAreaNames } from "@/lib/ai-areas";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import type { Feature } from "./types";

export const ai: Feature = {
  routes: ["(app)/settings/ai", "connect/ai"],
  async ProfileSection() {
    if (!(await loadCompanyFeatures()).ai || aiUnavailable()) return null;
    const user = await selfServiceIdentity("ai");
    const prisma = await db();
    const allowed = await prisma.user.findFirst({
      where: { id: user.id, isActive: true, aiAccess: true },
      select: { id: true },
    });
    if (user.payrollOnly || !allowed) return null;
    const connections = await aiConnections(prisma, user);
    const { AiConnections } = await import("@/app/me/profile/ai-connections");
    return createElement(AiConnections, {
      clients: AI_CLIENTS.map(({ name }) => {
        const connection = connections.find((row) => row.client === name && row.connectedAt);
        return {
          name,
          connection: connection
            ? {
                id: connection.id,
                areas: aiAreaNames(connection.areas),
                lastUsedAt: connection.lastUsedAt && formatDateTime(connection.lastUsedAt),
              }
            : null,
        };
      }),
    });
  },
};
