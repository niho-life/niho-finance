import type { Feature } from "./types";

export const externalApi = {
  async openWork(db) {
    return {
      externalApi: await db.webhookDelivery.count({
        where: { state: { in: ["waiting", "sending"] }, endpoint: { enabled: true } },
      }),
    };
  },
  async *actions(db, today, options) {
    if (options.commentRole !== "owner") return;
    const endpoints = await db.$queryRaw<{ integrationId: string; name: string }[]>`
      SELECT e.integration_id AS "integrationId", i.name
      FROM webhook_endpoint e JOIN integration i ON i.id=e.integration_id
      WHERE e.url IS NOT NULL AND EXISTS (SELECT 1 FROM company WHERE external_api_enabled)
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
      title: e.name,
      status: "通知停止",
      label: "送信結果を確認する",
      href: "/settings/integrations/" + e.integrationId,
    }));
  },
} satisfies Feature;
