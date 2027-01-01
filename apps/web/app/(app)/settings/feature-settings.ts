import type { getCompanyFeatures } from "@niho-finance/db";

export function featureSettings(
  features: Pick<
    Awaited<ReturnType<typeof getCompanyFeatures>>,
    "chatNotifications" | "externalApi" | "preapproval" | "expenseRequests"
  >,
  owner: boolean,
) {
  return {
    chatNotifications: owner && features.chatNotifications ? "/settings/chat" : null,
    externalApi: owner && features.externalApi ? "/settings/integrations" : null,
    preapproval: features.preapproval ? "/settings/requests" : null,
    expenseRequests: features.expenseRequests ? "/settings/expense-items" : null,
  };
}
