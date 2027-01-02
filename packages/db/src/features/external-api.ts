import { deliveryEnabled } from "../changes";
import type { Feature } from "./types";

export const externalApi = {
  async openWork(db) {
    return {
      externalApi: await db.webhookDelivery.count({
        where: {
          endpointId: { not: "own" },
          state: { in: ["waiting", "sending"] },
          endpoint: { enabled: true },
        },
      }),
    };
  },
  async *actions(db, today, options) {
    if (options.commentRole !== "owner") return;
    const pending = await db.ownRelease.findFirst({
      where: { active: true, approvedAt: null },
      select: { hash: true },
    });
    if (pending)
      yield [
        {
          key: "own:approval",
          category: "record",
          kind: "problem",
          date: today,
          title: "会社専用の部分",
          status: "承認待ち",
          label: "承認内容を確認する",
          href: "/settings/own",
        },
      ];
    const endpoints = await db.$queryRaw<{ integrationId: string; name: string }[]>`
      SELECT e.integration_id AS "integrationId", i.name
      FROM webhook_endpoint e JOIN integration i ON i.id=e.integration_id
      WHERE (e.url IS NOT NULL OR (i.id='own' AND e.enabled)) AND ${deliveryEnabled}
        AND EXISTS (SELECT 1 FROM webhook_delivery d WHERE d.endpoint_id=e.integration_id
          AND d.state='stopped' AND d.result IS DISTINCT FROM 'excluded'
          AND CASE WHEN d.name='test' THEN d.result='410' AND NOT e.enabled
            ELSE d.position>e.start_position END)
    `;
    yield endpoints.map((e) => ({
      key: "webhook:" + e.integrationId,
      category: "record",
      kind: "problem",
      date: today,
      title: e.integrationId === "own" ? "会社専用の処理が停止" : e.name,
      status: e.integrationId === "own" ? "処理停止" : "通知停止",
      label: e.integrationId === "own" ? "処理結果を確認する" : "送信結果を確認する",
      href:
        e.integrationId === "own" ? "/settings/own" : "/settings/integrations/" + e.integrationId,
    }));
  },
} satisfies Feature;
